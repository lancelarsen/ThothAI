# Thoth

Thoth helps Codex learn how your project works. It reads your existing guides, asks about decisions the code cannot explain and brings in specialists such as Designer, Developer, QA and Scribe when a task needs them.

## Install in Codex

Open Codex and paste this request into a chat:

```text
$skill-installer Install all ten Thoth skills from https://github.com/lancelarsen/ThothAI on main. Install every skills/thoth* directory together, including skills/thoth itself.
```

## Set Up Your Project

Open the project folder in Codex. In a fresh chat, enter:

```text
$thoth Set up this project.
```

Thoth inspects the folder, asks about missing project decisions and proposes the files it would add or update. You can start with project Markdown on a fresh machine. Existing projects can keep their own architecture, design and workflow guides. See the [installation guide](docs/install.md) for prerequisites, verification and the optional managed Windows setup.

## Work With Thoth

For a first task, try `$thoth Plan a small change using this project's conventions.` Thoth can consult the project guides, identify the specialists the task needs and tell you what would demonstrate that the change works. The managed Windows workflow adds checked updates and durable decision storage.

## License

Thoth uses the [MIT License](LICENSE). Adapted material and third-party components have their own [notices](THIRD_PARTY_NOTICES.md).
