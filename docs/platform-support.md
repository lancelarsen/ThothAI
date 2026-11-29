# Platform Support

Thoth's product requirement is to work in any project, existing or new, wherever Codex runs and has permission to perform the requested operation. Project language and application deployment target do not determine the development machine's operating system.

## Current Availability

| Platform | Implementation | Verification And Delivery |
|---|---|---|
| Windows x64, local NTFS | Available through the published installer | Existing guided setup and recovery acceptance evidence |
| macOS x64 and ARM64, including Apple Silicon | Implemented in the development tree for `0.1.0-dev.34` | Native execution and publication pending |
| Linux x64 and ARM64 | Implemented in the development tree for `0.1.0-dev.34` | Native execution and publication pending |
| Windows ARM64 | Product target | Current Windows native helper remains x64 |

The Mac/Linux code is currently held in the development workspace. Installing the skills from this repository's current published source still selects the earlier Windows helper. Publishing the updated implementation and selecting its source revision are separate remaining delivery steps.

## Mac And Linux Implementation

The development implementation includes platform and processor detection, per-user helper storage, a Python file backend, memory and history operations, transaction recovery, a registry helper, and platform-aware Codex launching. Setup, synchronization, and detach use the shared workflow through the selected native backend. Existing Windows record identities remain supported.

The current runtime policy requires Python 3.9 or newer, installed Git, Codex CLI `0.171.0`, and Node `24.22.3`. Bootstrap verifies selected executable identities and can provision Node using the official versioned checksums. Initial provisioning needs network access.

macOS stores its helper under `~/Library/Application Support/Thoth`. Linux uses `$XDG_DATA_HOME/thoth`, falling back to `~/.local/share/thoth`. Project memory stays in the selected external private storage.

A development checkout containing the new implementation can provide its trusted source tree to the Python bootstrap through `--source-root`. A standalone installed skill will need the new published source revision before it can provide the same Unix setup.

## Permissions And Recovery

Thoth checks access when performing an operation and reports the affected path when access is denied. Reading project files can run with read access. Installation, memory writes, and Git operations require permission for their respective destinations.

The Unix design uses cooperative file locks, private storage, exclusive publication, and retained recovery files. Lock guardians preserve writer exclusion after helper interruption until the owning process exits. Unix advisory locks have limits when unrelated same-user processes alter files concurrently. Windows held-object protection remains platform-specific.

## Verification Status

The development test run passed 235 TypeScript tests and 17 Python tests. One existing fixture failed when this session denied hardlink creation. Twelve Unix-only cases were skipped on the Windows host. Compilation, documentation checks, and package-content checks passed.

Actual Mac/Linux provisioning, full setup, Doctor, saved-decision recall, updates, and interrupted-operation recovery still need native execution. Source review and portable tests establish implementation progress. Platform acceptance will be recorded after those workflows run on the target systems.

See the [installation guide](install.md) for the current published setup workflow.
