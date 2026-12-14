# Install Thoth for Codex

ThothAI brings project knowledge, skills, specialist responsibilities, and memory to your Codex workflow. After the one-time skill installation, one command starts guided setup for a project, existing or new. See [capabilities and evidence](capabilities.md) for the demonstrated scope.

## Install the Skills Once

Open Codex and paste this into a chat:

```text
$skill-installer Read https://raw.githubusercontent.com/lancelarsen/ThothAI/main/release/update-channel.json and use its installerCommit as --ref for lancelarsen/ThothAI. Install every skills/thoth* directory together from that exact commit. Preserve existing copies. Stop if the manifest or its 40-character hexadecimal commit is missing or invalid.
```

Install all twenty-four sibling skill directories from the same revision. The built-in installer accepts all paths in one invocation and needs Python and GitHub access. The [command list](../skills/thoth/references/commands.md) covers every skill and role.

## Find a Command

Type `$thoth` in the Codex composer and scroll the skill picker to browse installed Thoth skills. Select **Thoth Commands** or send `$thoth help` for the list in chat, with everyday commands first and all eleven roles included.

Select **Thoth Install**, **Thoth Update**, or **Thoth Interview** to open those workflows directly from the picker. The equivalent `$thoth install`, `$thoth update`, and `$thoth interview` forms also work in chat.

## Talk to a Role

Type `$thoth` and scroll to **Thoth Role Inquisitor**, **Thoth Role Builder**, or another role. Select it and write your request. You can also use `$thoth-inquisitor What could break with this change?` or `$thoth-designer Remember to avoid icon-only buttons in this project.`

Role entrypoints share Thoth's existing workflows. Questions stay questions, and explicit remember requests use project learning and the appropriate authority. A role skill does not itself launch a separate agent. Codex controls how the picker filters and orders results. Managed projects include entrypoints for selected roles and preserve disabled roles during updates.

## Set Up a Project

Open the project folder in Codex and send this in a fresh chat.

```text
$thoth install
```

The Windows x64 installer selects helper `2026.1213.10` from immutable source revision `e631e5600572f78444715d4ce1e0154dacbf7c61`, with archive SHA-256 `1a753fa597187e28f4dcec2da295067a45c92af31278b0398937263d2e29b7f2`. This distinct release identity preserves the guard against changed helper content under an earlier version label. See [installer verification](installer-verification.md#current-2026121310-release) for bootstrap evidence, historical existing-project update acceptance, and remaining limits. Use a local NTFS checkout. Mac/Linux source is published, but native verification remains pending and Unix provisioning still requires an explicit trusted source checkout. See [platform support](platform-support.md) for prerequisites and verification status. Codex needs access to the project and your Codex home, and network access for the first installation. Bootstrap uses Python 3.9 or newer. The first download can exceed 400 MB when portable PowerShell and Git are needed. Subsequent setup runs verify the cached tools. Open the folder as a trusted project in Codex. The helper respects your existing trust settings.

`$thoth install` starts by inspecting the project and recommending the next useful step. Codex reuses existing decisions, applies routine defaults within scope, and asks about choices that affect the project. If there is no remote, Thoth recommends creating a private GitHub repository and committing and pushing after each completed, verified change. Codex records the agreed policy and asks for push permission only when it is missing.

Codex prepares the Windows helper and external project storage. It translates your answers into a review of the actual files, applies the reviewed changes and checks installation status, Doctor and memory readiness. You can ask to see the proposal before any project setup writes if you only want to plan.

| Installed Component | What You Get |
|---|---|
| Project guides | Routes for AGENTS, PROJECT, ARCHITECTURE, DESIGN, CONVENTIONS, DEVELOPMENT, TESTING, WORKFLOW, CODEMAP, API, LEARNINGS, ROADMAP, DATA, SECURITY_MODEL and OPERATIONS. Existing guides can serve the same topics under their current names. |
| Specialists | Eleven role charters cover the [Order of Thoth](../README.md). Codex uses the relevant charters when delegating work. |
| Memory | A persistent project store and supported decision retrieval. Say `Remember this decision` to save a decision. Accessible raw history has its own capture and retention rules. |
| Helper | A version selected by the installed Thoth skill, kept outside the application. Subsequent chats use the recorded project and storage identity. |

The [installer verification](installer-verification.md) records the tested source revision, fresh Windows setup, memory readback, unchanged repeat, and remaining platform limits.

## See Specialist Updates

Installed and updated Thoth projects require visible messages from each participating specialist, such as `[🔨 Builder] I am updating the control` and `[🔍 Inquisitor] I verified both states`. Vizier relays actual received start updates, meaningful milestones, and results or blockers into the main conversation before its synthesis. Activity banners and child-only messages do not satisfy this requirement. Only relevant roles participate, and a role pass must not be presented as an independent agent.

After an authorized Markdown rule, decision, or lesson write succeeds and the saved content is checked, the writing role reports what it recorded with a clickable file link. Proposed or failed writes remain explicit. This reporting requirement does not authorize additional writes.

The rules ship in Thoth's managed project instructions, skills, and role charters. Existing projects receive them through a reviewed Thoth update; projects without Thoth and global AGENTS instructions remain unchanged. These are model instructions with behavioral verification, not a host-level message-delivery guarantee.

## Run the Interview Again

Send `$thoth interview` to revisit the project's decisions, or add a topic such as `$thoth interview hosting`. Codex uses the current project context and focuses on gaps and choices you want to revisit. You get a recap of answers, proposed changes, and open questions. The interview can also run before installation.

## How Codex Runs Setup

The installed user skill includes `scripts/bootstrap.ps1` and its Python implementation. If PowerShell script execution is restricted, Codex can invoke the same trusted Python implementation directly with `python -I bootstrap.py --project <absolute-project-path>` from the installed skill's scripts directory. Bootstrap returns the selected Node executable and a private `configFile`. Codex uses those values to run the adjacent `setup-project.mjs`:

| Action | Result |
|---|---|
| `prepare <configFile>` | Initializes or checks the workspace and returns the interview template and existing project evidence. |
| `review <configFile> <interviewFile>` | Checks the completed interview against current files and Codex capabilities and returns the proposed changes with a review digest. |
| `apply <configFile> <reviewDigest>` | Rechecks and applies the reviewed setup, then verifies the guides, charters and memory. |
| `status <configFile>` | Reports the installation and any transaction that needs attention. |

Codex fills in the paths, writes the interview file outside the project and follows the current operation through completion. The full helper workflow uses ordinary Codex delegation with the installed role charters. Role indexes populate as the roles acquire project knowledge.

## Resume or Troubleshoot

The bootstrap keeps the helper, a per-project binding and private storage under your local application data directory. In a later chat, Codex can run the bootstrap from the installed user skill again for the same folder to locate the binding. The helper checks the project pin before use. For a first check, ask Scribe which project guide was recorded during setup. If you move a managed checkout, identify its existing storage before attempting recovery.

After an interruption, run the same setup request in the same project. Codex should report the existing state and any pending transaction before attempting further writes. If Codex reports a trust issue, open the intended folder and review its trust setting. A changed helper pin or a conflicting existing guide calls for diagnosis before applying changes.

If the skill name is missing in a fresh chat, check the Codex skills list and reopen the app. If a previous skills installation stopped on an existing folder, ask Codex to compare the installed skills with the selected GitHub revision, preserve local edits and bring the set up to date. An older user skill can still offer the earlier Markdown setup until updated.

For the lighter workflow, ask explicitly for Markdown-only setup. For manual diagnosis, see the [development commands](../DEVELOPMENT.md#runtime-and-setup), [trusted launcher guide](trusted-invocation-guide.md) and [project lifecycle guide](project-lifecycle-guide.md).

## Update an Existing Project

In the project's Codex chat, enter:

```text
$thoth update
```

Thoth checks the published update, refreshes its sibling skills, reviews and applies supported helper and agent updates, and integrates relevant improvements into your project guides. It preserves project choices, customizations, decisions, and history, verifies the result, and follows your existing commit-and-push policy. It asks only when a conflict or missing prerequisite needs your decision. Markdown-only projects keep that mode.

User-level skill refresh affects the entrypoints available to your other projects; their managed installations remain unchanged. Use `$thoth check for updates` for a read-only preview. The supported Codex skill spelling uses `$`; `#thoth update` is plain-language text, not a native command registration. See the [update procedure](../skills/thoth-sync/references/update-workflow.md#complete-update-request) for scope and verification limits.

## Start the Plan as a Goal

When the plan is ready, Thoth asks: "Shall I start building the first working version from this plan as a goal?" Replying yes requests a native goal using that plan and its acceptance criteria. When Codex exposes the required goal tools and permits execution, Thoth creates the goal or continues the matching active goal, then starts implementation. You do not need to type `/goal` separately in that case.

If the host requires leaving Plan mode or lacks native goal tools, Thoth reports the specific next action. It does not claim goal tracking started merely because implementation began.

## Choose a UI Direction

For a new interface or a material UI design choice, Thoth finishes the essential interview and has Designer generate a focused set of concept images appropriate to the decision. Each has a number and name so you can compare them, choose one, or combine ideas. Designer recommends the strongest options and asks which you prefer. The chosen images and concrete design decisions become references in your project's DESIGN guide before implementation begins.

Existing applications retain their established design language. Backend work, small fixes that follow existing patterns, and work with an applicable approved design skip the new concept set. You can override the default count or delegate the choice. If image generation is unavailable, Thoth reports the gap instead of counting text descriptions as images. See [Choose UI Concepts](../skills/thoth-plan/SKILL.md#choose-ui-concepts).

## Stay Informed About Updates

Thoth checks a small ready-release manifest at most once every 24 hours when you use its commands. It compares global skills and project-local versions separately, shows a new-release notice once per project, and keeps working. It never installs an update automatically. Offline checks fail quietly; explicit checks report what could not be verified.

Use `$thoth check for updates` to bypass the cache, or `$thoth update` to review and apply the ready update. See [Update Notices](update-notices.md) for caching, channel policy, and verification limits.

## Decide Where the Product Will Run

Thoth considers hosting and runtime once it understands the product and its users. For a website, it may recommend starting locally and defer production hosting. When comparing production hosts, it considers Codex Sites alongside suitable alternatives. For a desktop app, it establishes the intended operating systems before choosing platform-specific tools.

Only relevant follow-ups are asked: for example, offline use and local data for desktop apps, or persistence, authentication, and backend work for a website. Existing decisions are reused. Thoth verifies the selected platform's required capabilities before recommending services and records production separately from development and preview. An undecided future host can remain open for a local prototype, with a revisit point before dependent technical commitments.


## Specialist Learning

Vizier succeeds Chief and Coordinator. The [role mapping](../skills/thoth/references/role-routing.md#the-order-of-thoth) lists all compatible commands and stored keys. Existing records keep their identity. New guided installations include Sage. A managed [Thoth update](../skills/thoth-sync/references/update-workflow.md#include-sage-by-default) adds Sage to projects that predate it unless the project opted out. Existing automation and sharing settings stay in place. [Sage](../skills/thoth-sage/GUIDE.md) works with explicitly recorded outcomes. Choose Isolated, Suggest, Private or Manual during setup. Suggest keeps proposals local until approved. Private authorizes local inbox contributions only. No setting grants public release permission.


## Automatic Sage Reviews

When a project selects Sage and permits local measurements, Vizier uses [automatic checkpoints](../skills/thoth-goal/references/coordination.md#automatic-sage-checkpoints) during ordinary work. Sage checks trends after ten comparable measured outcomes, handles due weekly and monthly reviews on the next checkpoint and flags changes for investigation. A scheduled host can also request these reviews. The installer does not create background tasks. A host that skips the instructions can miss an observation.

Use the [Sage guide](../skills/thoth-sage/GUIDE.md#automatic-task-review) to verify status or disable automation. Suggest keeps new candidates local until approved. Only Private permits automatic bounded contributions to an available local Main inbox. Automation never grants permission to collect chat history, run paid experiments or publish suggestions.

## Specialist Development

Each selected role receives ROLE.md, GUIDANCE.md, CHECKLISTS.md and SKILLS.md in `.thoth/agents/<role>/`. After setup with Sage automation enabled, open `.thoth/local/agents/<role>/PERFORMANCE.md` for coaching and follow-up. Vizier uses the directory `coordinator`. Local MEMORY.md, LEARNINGS.md and LESSONS/ stay with the checkout. Preserve these ignored notes when moving machines. See [professional development](../skills/thoth-sage/GUIDE.md#professional-development).

## Local Project Status

Open `.thoth/local/status.json` for the installed project version, weekly and monthly review dates, task outcomes since the latest review and pending local suggestions. The update time and success flag describe the last shared default-channel attempt, including failures. Times are UTC. A null value means no verified value is available. Tasks count Vizier completions. Specialist outcomes are counted separately. Both exclude manual records and personal observations.

Setup, writable Thoth checks and local Sage changes refresh this ignored view. A scheduled review of other projects updates the journal. Each checkout catches up on its next writable use. Disabled automation leaves the file untouched. The journal and installation records remain authoritative. Keep this file local and out of Git.
