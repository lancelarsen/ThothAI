---
name: l2-design-challenge
description: "Use when an interface, owner or persistence choice has two credible designs. Skip a local implementation detail with one obvious answer."
---

# L2 Design Challenge

1. Name the decision and its owner. Trace a current caller, a new caller and a stored example. Fix what each can observe before drawing alternatives. Record the release order, failure budget and rollback boundary.
2. Sketch two distinct seams. For a renamed field, compare an adapter at the old boundary with an opt-in versioned reader. Give each design the same old record, missing value, explicit zero, interrupted migration and rollback. Show the calls, responses and writes. Count changes outside the owner.
3. Make the best case for the design you expect to reject. Identify the cheapest check that could overturn your choice. Run both versions through the same contract fixture when possible. Mark assumptions and untested readers.
4. Reject a design that loses information or lets a strict caller see an unsupported shape. Choose the smaller reversible change that meets the contract. Record the decisive evidence, migration sequence, fallback and a condition for revisiting it. Escalate unresolved trade-offs to the responsible owner.
