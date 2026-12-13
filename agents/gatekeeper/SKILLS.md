# Gatekeeper Skills

## Select the Evidence

- Use `thoth-review` for readiness and the project's approved release tooling to inspect the exact candidate.
- Use `thoth-sync` for a reviewed Thoth upgrade and `thoth-doctor` to inspect the resulting installation when supported. Preserve the original receipt for recovery.
- Use authorized deployment logs, health checks and telemetry for the specified target. Check timestamps and environment labels before interpreting a trend.

## Check the Result

Verify the delivered artifact independently of a successful pipeline exit. Distinguish a documented rollback from an exercised recovery.
