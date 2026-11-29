# POSIX Workspace Contract

Owner: Architect. Status: implemented source, native macOS/Linux acceptance pending.

## Platform Selection

The [platform factory](../packages/filesystem/src/platform-bridge.ts) selects the packaged Python backend on macOS and Linux. Bootstrap supplies canonical external Python and Git identities, plus a measured Codex CLI 0.171.0 descriptor. The helper verifies executable hashes before launch. The shared transaction, setup, memory, history, sync, and detach workflows use this factory. The existing Windows bridge and stored Windows identities remain supported.

The implementation uses Python 3.9 or newer, Node 24.22.3, and operating-system exclusive rename primitives. Linux uses renameat2 with RENAME_NOREPLACE. macOS uses renameatx_np with RENAME_EXCL. Unsupported filesystem operations return a failure with recovery state retained. No network-filesystem acceptance is claimed.

## Identity And Private State

POSIX object identities have the form posix followed by a colon and 48 lowercase hexadecimal characters. The first 16 encode st_dev and the remaining 32 encode st_ino. Existing Windows identities retain their original encoding. These identifiers describe observed filesystem objects. Moving a checkout or private store between machines requires separate rebinding and migration work.

Snapshots contain the exact content digest, bytes, uid/gid/mode fingerprint, and permission mode. Directory descriptors and no-follow component access constrain operations to the selected roots. Ordinary file aliases, multiply linked files, and unsupported metadata are refused. Private directories use mode 0700 and files use mode 0600, owned by the current user. The SQLite store creates its initial file with exclusive creation and mode 0600 before opening the database. Existing private files and recovery sidecars must retain restricted access.

## Locks And Recovery

The adopted Unix boundary is cooperating local processes. Advisory locks serialize Thoth writers. A forked guardian inherits each held lock and retains it after bridge death until the Node parent exits. Confirmed bridge close requests guardian release and waits for its exit. The registry guard performs its writes in the process holding its own lock.

Writes retain the original object before publishing a replacement through exclusive rename. Source and destination observations are checked against recorded identities and hashes. Unexpected moved objects are retained for diagnosis. The shared journal records the pending edge before a move, allowing the original transaction to continue after an interrupted response. Publication retries check already-published destinations before requiring the retained stage.

POSIX locks do not prevent an unrelated editor or same-user process from changing names or bytes. Source validation and pathname-based movement cannot provide the Windows held-object exclusion behavior. The implementation checks before and after operations and retains conflicts, but arbitrary hostile namespace races and power-loss durability remain outside its guarantee.

## Reviewed Removal

The POSIX implementation validates issued removal records and their private anchors, quarantines the expected object through exclusive rename, checks its observation, and removes the verified quarantine entry. Mismatched occupants remain retained. The final observation-to-unlink interval can race an uncooperative same-user process. This platform-specific cooperative removal boundary was adopted for the owner's requested best-supported Unix implementation. The [Windows removal implementation](../packages/filesystem/native/windows/RootLease.cs) retains its held-object semantics.

## Verification

The Python bridge and storage tests exercise native operations on POSIX hosts. The [workspace integration tests](../packages/transactions/test/posix-workspace.test.ts) invoke the actual Node-to-Python backend and include a terminated worker followed by fresh-process recovery of its original transaction. They explicitly skip on Windows. Portable policy checks, TypeScript compilation, and Windows regression checks provide source-level evidence only. See the [platform support](platform-support.md) for actual executed results and remaining platform runs.
