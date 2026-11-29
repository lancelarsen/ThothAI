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

Codex prepares Thoth's helper, reads the project and interviews you about the choices it cannot infer. It uses your answers to set up the fifteen project guides, ten specialist roles and project memory. Existing guides can keep their paths and contents. Codex reviews the proposed changes, applies them and checks the installation. See the [installation guide](docs/install.md) for requirements and recovery.

Thoth targets Codex projects on Windows, macOS, and Linux with the permissions needed for each operation. The published installer currently supports Windows x64 with a local NTFS project. Mac/Linux x64 and ARM64 support has been implemented in the development tree for `0.1.0-dev.34`. Publication and native platform verification remain pending. See [platform support](docs/platform-support.md) for the current status.

## Work With Thoth

For a first task, try `$thoth Plan a small change using this project's conventions.` Thoth can consult the project guides, identify the specialists the task needs and tell you what would demonstrate that the change works. Say `Remember this decision` when you want Scribe to save a project decision for a future chat.

## License

Thoth uses the [MIT License](LICENSE). Adapted material and third-party components have their own [notices](THIRD_PARTY_NOTICES.md).
