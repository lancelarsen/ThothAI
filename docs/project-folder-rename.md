# Rename a Managed Project Folder

Use this workflow for an existing Windows project on a local drive. The new folder must be a fresh sibling on the same volume. Update the installed user tools and the project to the same rename-capable release first. Older helpers cannot open the migrated transaction ledger.

## Before the Move

- Keep the project identifiers, private storage location and Sage privacy settings. Record the current Git revision, pending work, Doctor result and accessible history IDs.
- Finish pending setup, sync, learning and recovery operations. Close editors, terminals and other processes using the directory. Keep the rename driver and its working directory outside both paths.
- Launch the installed user skill's `scripts/rename-project.py` through trusted Python with `-I -B`. Supply absolute paths with `--source` and `--destination`. An existing alias is accepted only with `--replace-junction` and only when the Windows handle points to the source itself.
- Inspect the review. Repeat the command with `--apply REVIEW_DIGEST` for that exact project. A sharing violation leaves the live checkout in place. Never delete a directory to clear a conflict.

## Recovery and Verification

The driver saves a private operation receipt before moving the folder. It uses the directory identity, the original project and checkout IDs and the original storage. Completed transactions retain their recorded paths. New operations use the new path. The source and destination names remain reserved to that directory identity.

If the folder has moved, rerun the same driver from the original release with the same two paths and `--resume`. Do not start a new installation. If Windows reports a parked junction, inspect the reported path and the two project paths before continuing. Never recursively remove a junction. If the folder has not moved, resolve the blocker and review again.

Confirm Doctor, the original history IDs, the existing Sage settings and Git state. Reopen the new folder and repoint the existing Codex project root. Keep its project ID and prior chats. The driver does not edit Codex databases, rename GitHub repositories or change stored conversation text. Review and commit the managed manifest change separately.

The helper uses a transaction to update the live binding and installation. The native manifest swap and directory move use separate recovery steps. A crash can leave the operation incomplete. Keep the private operation receipt and the exact helper available until verification succeeds.
