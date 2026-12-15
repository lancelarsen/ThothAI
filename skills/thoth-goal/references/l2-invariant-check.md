---
name: l2-invariant-check
description: "Use for deterministic transformations, parsers, merges or state transitions with a documented rule. Skip subjective output and live services."
---

# L2 Invariant Check

1. State one observable guarantee. Cite the contract and one real caller. Separate valid inputs from invalid ones. Derive expected results independently of the implementation. Stop if the expected behavior is ambiguous.
2. Keep an ordinary example. Add a small matrix of independent factors such as boundaries, encoding, repeated calls, conflicting edits and empty values. Use the project test runner. Prefer exhaustive combinations up to 128 by default. For larger sets cover interacting pairs and record a fixed seed if sampling.
3. Check output and side effects. Test an invalid case if rejection is required. For a reversible update, compare preserved data byte for byte and replay the operation.
4. Pass an intentionally wrong result through the same check, in memory or an isolated fixture. Change just the promised property. Require rejection for the intended reason. If it slips through, fix the test before trusting a green run. Never damage a working tree to create a negative control.
5. On failure retain the smallest reproducer and distinguish a product defect from an incorrect assumption. Report the rule, input count, command, observed failures and controls caught separately. List untested boundaries. Have a reviewer derive a different failure case when independent verification is required.
