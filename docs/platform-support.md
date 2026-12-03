# Platform Support

Thoth's product requirement is to work in any project, existing or new, wherever Codex runs and has permission to perform the requested operation. Project language and application deployment target do not determine the development machine's operating system.

## Current Availability

| Platform | Implementation | Verification And Delivery |
|---|---|---|
| Windows x64, local NTFS | Available through the published installer | Existing guided setup and recovery acceptance evidence |
| macOS x64 and ARM64, including Apple Silicon | Source published as `0.1.0-dev.41` | Native execution and pinned-installer adoption pending |
| Linux x64 and ARM64 | Source published as `0.1.0-dev.41` | Native execution and pinned-installer adoption pending |
| Windows ARM64 | Product target | Current Windows native helper remains x64 |

The Windows installer selects dev.41 from immutable source revision `a3c2755441100fccb327f3cb878e22b9ca3f2820`. The distinct version corrects reuse of the dev.34 label for changed measured content; the same-label sync guard remains intact. See [current release verification](installer-verification.md#current-dev41-release) for the exact archive checksum and remaining update checks. The Mac/Linux code is also published, but Unix provisioning remains an explicit trusted-source-checkout path pending native qualification. Updating the Windows pin does not establish native Mac/Linux acceptance.

## Mac And Linux Implementation

The development implementation includes platform and processor detection, per-user helper storage, a Python file backend, memory and history operations, transaction recovery, a registry helper, and platform-aware Codex launching. Setup, synchronization, and detach use the shared workflow through the selected native backend. Existing Windows record identities remain supported.

The current runtime policy requires Python 3.9 or newer, installed Git, Codex CLI `0.171.0`, and Node `24.22.3`. Bootstrap verifies selected executable identities and can provision Node using the official versioned checksums. Initial provisioning needs network access.

macOS stores its helper under `~/Library/Application Support/Thoth`. Linux uses `$XDG_DATA_HOME/thoth`, falling back to `~/.local/share/thoth`. Project memory stays in the selected external private storage.

A trusted checkout of this published source can provide its tree to the Python bootstrap through `--source-root`. A standalone installed skill still needs that explicit source checkout for Unix setup; automatic Unix provisioning from the pinned archive remains a separate qualification step.

## Permissions And Recovery

Thoth checks access when performing an operation and reports the affected path when access is denied. Reading project files can run with read access. Installation, memory writes, and Git operations require permission for their respective destinations.

The Unix design uses cooperative file locks, private storage, exclusive publication, and retained recovery files. Lock guardians preserve writer exclusion after helper interruption until the owning process exits. Unix advisory locks have limits when unrelated same-user processes alter files concurrently. Windows held-object protection remains platform-specific.

## Verification Status

The earlier development test run passed 235 TypeScript tests and 17 Python tests. One existing fixture failed when that session denied hardlink creation. Twelve Unix-only cases were skipped on the Windows host. Compilation, documentation checks, and package-content checks passed. These are historical results, not a full dev.35 acceptance run.

Actual Mac/Linux provisioning, full setup, Doctor, saved-decision recall, updates, and interrupted-operation recovery still need native execution. Source review and portable tests establish implementation progress. Platform acceptance will be recorded after those workflows run on the target systems.

See the [installation guide](install.md) for the current published setup workflow.
