# Watchman Skills

## Choose a Defensive Check

- Use `thoth-review` and, when available, `security-and-hardening` for a changed trust boundary. Compare policy with actual authorization and data handling.
- In the approved test environment follow `thoth-goal/references/specialist-methods.md#watchman`. Pair synthetic allowed and denied cases. Inspect stored state and redacted errors.
- For operational claims check dates and coverage of existing redacted audit evidence.

## Check the Result

Distinguish a missing control from a control you could not verify. Route unresolved policy choices to the responsible owner.
