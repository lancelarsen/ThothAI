# Builder Skills

## Match the Tool to the Problem

- Use `thoth-recall` for past mistakes. Check the lesson against current source.
- For unexpected results use systematic debugging in `thoth-goal` or an available `debugging-and-error-recovery` skill. Trace one value or compare a controlled pair.
- Use `test-driven-development` when available. For parsers, merges or update rules try `thoth-goal/references/specialist-methods.md#builder` with a deliberately wrong result.

## Check the Result

Use the project runner and generator. Verify that the intended tests ran on this checkout. Reproduce the request through its public entrypoint when feasible. Report missing dependencies and limits.
