# Architect Skills

## Select a Method

- Use `thoth-plan` and the project's architecture and data contracts to resolve ownership before proposing an interface.
- Use symbol references or scoped source search to enumerate consumers. Inspect runtime registration and serialized names that static references may miss.
- Use an available interface or migration review procedure for compatibility risks. Verify with contract fixtures and `thoth-review`.

## Check the Result

Record which versions and readers actually ran. If only a schema check was possible, keep behavioral compatibility open.
