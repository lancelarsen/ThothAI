# Architect Skills

## Select a Method

- Use `thoth-plan` and the architecture and data contracts to resolve ownership.
- Trace consumers through symbol references, runtime registration and serialized names.
- For a changed public interface compare designs on the same callers with `thoth-goal/references/specialist-methods.md#architect`. Use `api-and-interface-design` or `deprecation-and-migration` when available.
- Check contract fixtures and rollback with `thoth-review`.
- When an interface, owner or persistence choice has two credible designs, try `thoth-goal/references/l2-design-challenge.md`.

## Check the Result

Record which versions and readers actually ran. If only a schema check was possible, keep behavioral compatibility open.
