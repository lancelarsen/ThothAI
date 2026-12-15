---
name: l2-regression-hunter
description: "Use when a previously correct behavior breaks, a fix recurs or a boundary needs an independent check. Skip speculative faults without an observable requirement."
---

# L2 Regression Hunter

1. Derive the expected result from the contract, a verified earlier version or an approved fixture. Write it down before reading Builder's assertions. Identify one neighboring case that must stay unchanged.
2. Reproduce in an isolated copy. Hold input, runtime, settings and clock fixed across good and bad versions. Reduce the failing example. Where a prior build is unavailable, label the comparison as a contract check.
3. Change one dimension at a time. For an inclusive range test both endpoints, one outside value and a disallowed actor inside the range. Confirm a deliberately broken copy fails each relevant assertion for the intended reason. Keep experiments separate from the working tree.
4. Run the unchanged check against the repair, the preserved neighbor and a second unseen example. Report first result, revisions, versions, fixtures and any shared assumptions. Keep a deterministic regression test with the owning suite. If reproduction is intermittent, give the failure count and sample size instead of declaring success.
