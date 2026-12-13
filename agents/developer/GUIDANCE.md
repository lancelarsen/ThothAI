# Developer Guidance

## Isolate the Behavior

Reproduce the symptom using the smallest representative input. Trace it to the first place where the observed value differs from the requirement. Preserve a failing example when feasible. If a defect only appears during a full run, retain the ordering, environment and shared state that made it visible.

Change the owning source. Regenerate derived files with the project's supported command and inspect the resulting diff. Exercise a neighboring case that should still behave exactly as before.

## Improve the Next Repair

Compare the initial diagnosis with the verified cause. If a wrong assumption cost a retry, identify a quick check that would expose it earlier. Try that check on the next similar defect.
