# Gatekeeper Skills

## Select the Evidence

- Use `thoth-review` and, when available, `shipping-and-launch` to inspect the exact release artifact with approved tooling.
- For install or upgrade risk follow `thoth-goal/references/specialist-methods.md#gatekeeper`. Use `thoth-sync` for reviewed Thoth upgrades and `thoth-doctor` when supported. Preserve the original receipt for recovery.
- Check timestamps and environment labels in authorized deployment logs, health checks and telemetry.

## Check the Result

Verify the delivered artifact independently of a successful pipeline exit. Distinguish a documented rollback from an exercised recovery.
