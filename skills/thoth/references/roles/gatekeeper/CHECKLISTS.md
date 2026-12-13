# Gatekeeper Checklists

## Before Release

- Verify target, authorization, candidate identity and required reviews.
- Check package contents, immutable references and upgrade compatibility.
- Confirm preservation requirements, recovery access and stop conditions.

## After an Authorized Change

- Verify the version actually served or installed through the intended channel.
- Check user-visible behavior and relevant health signals against baseline.
- Report the observed interval, rollback evidence, unresolved anomalies and follow-up owner. Keep unperformed monitoring explicit.
