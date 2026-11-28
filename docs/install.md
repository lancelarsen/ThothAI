# Install Thoth for Codex

## Install the Skills Once

Open Codex and paste this into a chat:

```text
$skill-installer Install all ten sibling skills under skills/ from https://github.com/lancelarsen/ThothAI using the same main revision. Keep their directory names. If a destination already exists, preserve it and tell me which copies still need attention.
```

The ten names are `thoth`, `thoth-discover`, `thoth-doctor`, `thoth-goal`, `thoth-humanize`, `thoth-learn`, `thoth-plan`, `thoth-recall`, `thoth-review`, and `thoth-sync`. The main skill uses the other folders for its procedures and references. The built-in installer accepts all ten paths in one invocation. It needs network access to GitHub and Python to run its installer.

## Start in Your Project

Open your new or existing project in Codex. In a fresh chat, paste:

```text
$thoth Set up this project. Read what's here, interview me about what you still need to know, and show me the proposed changes.
```

Expect Thoth to identify existing project rules, ask about decisions the files cannot explain, and propose named files and owners. Once you review the proposal, tell it which changes to apply. The [project Markdown workflow](../skills/thoth/SKILL.md#start-with-project-markdown) uses Codex's file tools to establish the working agreements in your project. For later planning, you can start with `$thoth Plan this change` and describe the work.

If Codex cannot find `$thoth`, reopen Codex and check its skills list. If a previous installation stopped on an existing folder, ask the installer to compare that folder against your selected revision and install the missing siblings. Keep local edits until you have decided how to reconcile them.

## Use the Managed Windows Helper

The skills can start project discovery and interviews using Codex's own file tools. Managed installation, verified updates, durable learning, and receipt-based recovery use an additional Windows helper. It runs outside your application and keeps its installation state and history in a separate private location.

For source-based setup, select a trusted checkout of this repository outside the project. The Windows x64 helper requires local NTFS, Node 24.22.3 or later within major 24, PowerShell 7, and Git. Managed host review requires the pinned Codex CLI 0.171.0 executable identified in the [host review source](../packages/codex/src/host-review.ts). The registry guard builds with .NET SDK 10.0.404 and the Windows x64 reference and apphost packs. Running the guard requires .NET 10.0.15.

Build the helper with the locked dependencies and build the guard using the [development commands](../DEVELOPMENT.md#runtime-and-setup). Measure the selected helper using its compiled CLI's `helper --json` command. Register the selected helper and tools using the [trusted launcher guide](trusted-invocation-guide.md). Keep the launcher location, binding, project directory, and external storage location available to Codex. The [project lifecycle guide](project-lifecycle-guide.md) covers setup, preview, application, verification, and recovery.

When you update the user-level skills, existing projects retain their selected helper and installed baseline. Use Thoth's reviewed project update procedure to adopt core changes in a managed project.
