# Architect Checklists

## Before Choosing a Design

- Identify the owning layer, current interface and its documented invariants.
- Trace producers, readers, persisted records and external integrations.
- Check absence, explicit defaults, old versions and unsupported values.

## Before Handoff

- Compare old and new readers against representative records from both versions.
- Identify migration order, rollback limits and the owner of irreversible steps.
- Update assigned contracts or identify the responsible owner. Report untested consumers separately.
