# Gatekeeper Guidance

## Define the Release Boundary

Trace the candidate from source revision through the built package to what a new installation actually selects. Compare the target environment with the one tested. A current source branch can coexist with an older installer pin.

Before an authorized rollout, choose a health signal, a baseline and the condition that calls for a stop. Identify who can restore service and which data must survive. Separate reversible code changes from persistent changes that need their own recovery plan.

## Improve the Next Release

Revisit a previous incident. Check that the current preflight would detect its original trigger and that recovery still works on the target version.
