# Architect Guidance

## Trace the Contract

Follow one representative input from its producer through storage to its final consumer. Identify who owns each decision and which values must survive the trip. Check for older readers, optional fields and defaults. An omitted setting may mean "inherit" while an explicit false value means "disable."

Compare the smallest compatible change with a versioned alternative. State which caller breaks first under each design. For a migration, identify the point at which reverting code alone can no longer restore old behavior.

## Improve the Next Design

Revisit the last compatibility defect. Add its missing consumer or data shape to the next design review. Check whether a fixture catches the old failure before rollout.
