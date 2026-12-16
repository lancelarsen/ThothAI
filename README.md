# ThothAI

**Bringing Wisdom to Your Agents.**

Give Codex the project knowledge, specialist skills, persistent memory, and traceable decisions it needs to work with your team. Thoth brings your project's conventions, past lessons, and working agreements into planning, implementation, and review.

Our goal is to bring that support to **any project, existing or new**, wherever Codex runs with the permissions it needs. Windows setup has been verified in the supported profile. Mac and Linux source is published, with native verification and adoption by the pinned installer still pending. See [platform support](docs/platform-support.md).

## 𓅝 The Order of Thoth

Thoth gives each specialist a responsibility, a memory and a way to learn from the work. The Vizier brings in the specialists a task needs. You can also ask a specialist directly.

| Current Name | New Name | Responsibility |
|---|---|---|
| Chief | 𓂀 **Vizier** | Leadership and coordination |
| Architect | 📐 **Architect** | Architecture and technical strategy |
| Researcher | 🐪 **Researcher** | Research and discovery |
| Designer | 🎨 **Designer** | Design and user experience |
| Developer | 🔨 **Builder** | Development and implementation |
| QA | 🔍 **Inquisitor** | Quality assurance and testing |
| Security | 🛡️ **Watchman** | Security and protection |
| Documentation | 📜 **Archivist** | Documentation and reference materials |
| Gatekeeper | 🗝️ **Gatekeeper** | Release readiness and standards |
| Scribe | 🪶 **Scribe** | Memory, decisions and project history |
| Sage | 🦉 **Sage** | Professional development and collective wisdom |

### Three Questions Before Release

- **Inquisitor** — What could be wrong?
- **Watchman** — What could be exploited?
- **Gatekeeper** — Are we ready to proceed?

### Four Questions About Knowledge

- **Researcher** — What can we discover?
- **Archivist** — What should we document?
- **Scribe** — What should we remember?
- **Sage** — What can we learn and improve?

### Team Updates

Each specialist starts an update with their symbol and name. For example, a fix might come back like this.

> [🔨 Builder] I fixed the date calculation and added a test for midnight.
>
> [🔍 Inquisitor] I checked both sides of midnight and the daylight saving change.
>
> [𓂀 Vizier] I verified the fix against the release checklist.

### Ask a Specialist

Try `$thoth-inquisitor What could break if we ship this change?` or `$thoth-builder Fix the issue and show me how you verified it.` See [all commands](skills/thoth/references/commands.md) for the full team. Codex supplies the delegation tools and permissions. Thoth distinguishes an independent review from one agent working through multiple roles.

### Keep Your Team's History

Run `$thoth update` in an existing project. The five new names share the [same records as their earlier commands](skills/thoth/references/role-routing.md#the-order-of-thoth). For example, `$thoth-developer` and `$thoth-builder` use the same project lessons and Sage history. Old names in earlier decisions stay intact. Leave the existing folders in place.

Each role has its own charter, guidance, checklists and skill references. With Sage enabled, [professional development](skills/thoth-sage/GUIDE.md#professional-development) gives each specialist a practice for the next task and tracks results over time. Project notes and reports stay local. Only reviewed, generalized lessons can become shared guidance.

## Start With One Command

First, install Thoth once. Open Codex and paste this request into a chat:

```text
$skill-installer Read https://raw.githubusercontent.com/lancelarsen/ThothAI/main/release/update-channel.json and use its installerCommit as --ref for lancelarsen/ThothAI. Install every skills/thoth* directory together from that exact commit. Preserve existing copies. Stop if the manifest or its 40-character hexadecimal commit is missing or invalid.
```

Then open your project in Codex and enter this in a fresh chat:

```text
$thoth install
```

That command starts guided setup. Thoth reads what is already there, asks about decisions it cannot infer, and prepares the project guides, specialist roles, and memory. For an existing project, it preserves and maps your established guidance. For a new project, it helps you define how the team will work. Codex reviews the proposed changes, applies the authorized setup, and checks the result.

The [installation guide](docs/install.md) covers prerequisites, permissions, and recovery. Thoth runs during development and does not add an AI service or runtime dependency to your application.

For a first task, try `$thoth Plan a small change using this project's conventions.`

## Put Project Knowledge to Work

Thoth gives agents a shared place to find the project's purpose, architecture, design, conventions, tests, security rules, and delivery process. Fifteen guide topics cover those responsibilities. Your existing documents can serve those topics under their current names.

A task can then carry the relevant decisions, source references, acceptance criteria, and open questions into the specialist's assignment. The intended benefit is better-informed work and less repeated explanation. General improvements in code quality, speed, or model intelligence still need comparative evidence.

## Use Skills That Fit the Work

The main `thoth` skill routes requests to eight focused workflows. Together they form nine coordination skills.

| Skill | Purpose |
| --- | --- |
| [Thoth](skills/thoth/SKILL.md) | Route the request and coordinate the relevant workflow |
| [Discover](skills/thoth-discover/SKILL.md) | Understand the project and resolve important unknowns |
| [Plan](skills/thoth-plan/SKILL.md) | Define the change, dependencies, and acceptance criteria |
| [Goal](skills/thoth-goal/SKILL.md) | Carry authorized work through implementation, review, and handoff |
| [Review](skills/thoth-review/SKILL.md) | Check the result against requirements and actual evidence |
| [Learn](skills/thoth-learn/SKILL.md) | Save, correct, or withdraw project decisions and lessons |
| [Recall](skills/thoth-recall/SKILL.md) | Retrieve relevant knowledge with its source and current status |
| [Doctor](skills/thoth-doctor/SKILL.md) | Diagnose installation state and capability gaps |
| [Sync](skills/thoth-sync/SKILL.md) | Adopt reviewed core updates while preserving project knowledge |

Type `$thoth` in the Codex composer to browse the scrollable skill picker. Select **Thoth Commands** or send `$thoth help` to see the full list, including all eleven roles and the Humanize writing utility. [Thoth Commands and Roles](skills/thoth/references/commands.md)

## Remember and Adapt

Say `Remember this decision` to ask Scribe to save a scoped decision and its known rationale. In a later chat, ask why the decision was made. Supported recall can retrieve the saved record, its sources, and whether it remains current.

When requirements change, decisions can be corrected, superseded, withdrawn, or explicitly reinstated. Future work can use the updated guidance while retained history explains the earlier choice. This is how Thoth adapts its project knowledge. Learning depends on supported capture or explicit recording, and using a lesson depends on retrieving and applying it during the task.

## Keep the Work Traceable

Thoth's records connect assignments and specialist findings to reviewed source state, verification evidence, and handoffs. Setup and update operations retain receipts for diagnosis and recovery. Missing evidence and capture gaps remain visible.

The [local activity view](docs/activity-view-contract.md) brings selected task records together. Its source is published and automated tests pass; browser acceptance remains pending. Complete automatic conversation capture and universal host-enforced review gates are not established capabilities. See [capabilities and evidence](docs/capabilities.md) for what has been demonstrated and what remains open.

## License

Thoth uses the [MIT License](LICENSE). Adapted material and third-party components have their own [notices](THIRD_PARTY_NOTICES.md).

## Update an Existing Project

In the project's Codex chat, enter:

```text
$thoth update
```

Thoth checks the published update, refreshes its sibling skills, reviews and applies supported helper and agent updates, and integrates relevant improvements into your project guides. It preserves project choices, customizations, decisions, and history, verifies the result, and follows your existing commit-and-push policy. It asks only when a conflict or missing prerequisite needs your decision. Markdown-only projects keep that mode.

User-level skill refresh affects the entrypoints available to your other projects; their managed installations remain unchanged. Use `$thoth check for updates` for a read-only preview. The supported Codex skill spelling uses `$`; `#thoth update` is plain-language text, not a native command registration. See the [update procedure](skills/thoth-sync/references/update-workflow.md#complete-update-request) for scope and verification limits.


## How Vizier Uses Specialists

A small question stays with Vizier. For a substantial interface change, Designer owns the experience, Builder implements it and Inquisitor checks the result. Vizier confirms the destination project and dispatches the selected specialists when the host and project permit it. Each specialist reports a start and a result or blocker in the main conversation, in their own voice. An unavailable agent or a local role pass is disclosed.

With Sage enabled, the existing assignment and checkpoint calls compare expected owners with the actual roster. Open **Specialists** and expand **Routing and Token Coverage** under **Vizier Coordination**. Check for missed roles, visible handoffs, independent review receipts and how many assignments supplied token counts. Extra help may be appropriate when the scope grows. Reported unnecessary work is counted separately.

[Specialist Routing](skills/thoth-goal/references/coordination.md#specialist-routing) covers the workflow. [Sage's assessment](skills/thoth-sage/GUIDE.md#vizier-coordination) uses local records without reading chat history or calling another model. Dashboard results reflect reported evidence. Main sees only eligible numerical summaries under existing sharing settings.

## Specialist Mastery

### Specialist Toolkits

Each member of the Order has a [toolkit](skills/thoth-goal/references/specialist-methods.md). Architect compares designs on real callers. Builder and Inquisitor check that tests catch a known mistake. Scribe checks which lesson still applies. These guides adapt six outside methods and include six focused L2 procedures. [Design Challenge](skills/thoth-goal/references/l2-design-challenge.md) compares two designs against the same callers. [Visual Fidelity](skills/thoth-goal/references/l2-visual-fidelity.md) measures a change against a reference at desktop and narrow widths. [Regression Hunter](skills/thoth-goal/references/l2-regression-hunter.md) checks the fix and a neighboring behavior. Use additional tools only when available and relevant.

Open **Performance** and expand [Thoth Impact Report](skills/thoth-sage/GUIDE.md#the-wisdom-of-thoth) to see which assignments recovered, which lessons helped on later work and how many token counts Sage measured. **Specialists** shows Vizier's coordination separately from delivery rework. Each project controls local measurement and future numeric reporting to Main. Both require permission.

Open **Performance** in the private dashboard to see [Skill Performance](skills/thoth-sage/GUIDE.md#skill-toolkits-and-performance). Sage separates reported use, confirmed nonuse and missing evidence. It compares similar tasks with one skill added to the same set of tools. Main sees anonymous totals. A specialist's tool names stay in the project.

Sage uses task, stack, risk and recent evidence to order suggestions. Invoking a short method records its owner and revision. A weekly health check flags outdated evidence and changed procedures. Sage also checks whether a combination helps compared with leaving out each skill in turn. [Collective Method Review](skills/thoth-sage/GUIDE.md#collective-method-review) lets participating projects opt in separately to suggest a retest.

The Academy gives each specialist synthetic work with and without a short method. A second pair reverses the order on new material within the existing allowance. Repeated improvement can qualify the method for independent review. Retiring a method preserves its history. A favorable exercise alone cannot establish a gain on real work.

### Council of Thoth

A specialist catches a mistake in a migration. Can another project avoid it? At goal close, Sage can flag one local case. With the Library enabled, Sage can remind the same specialist to test the fix on a similar task and later check a different task where the rule should stay out. Both checks use regular project work.

Did the mistake happen again? The project dashboard's **Library** shows first checks, rework and reported repeats, including unsuccessful attempts. Compare up to five tasks before the first test prompt with up to five from that point on for the same specialist, task category and known model. See whether the specialist reported using the lesson again without that prompt. These counts stay in the project.

The [Council of Thoth](skills/thoth-sage/GUIDE.md#council-of-thoth) turns a verified lesson into six choices covering the role, context, problem, change, destination and exception. Suggest keeps it local until you approve that proposal. Private can submit it automatically on this computer. Manual requires an approved export. Isolated keeps the Council off.

Main adds an eighth tab, **Collective Learning**. Follow a proposal through independent review, testing and publication. After release, compare similar tasks before and after the change. Sage shows how often specialists reported applying the lesson. Within that count, see how often the brief offered that lesson and an independent reviewer passed the work. The comparison alone cannot establish cause.

### Sage's Performance Ledger

**Tracked Work** shows assignments under the [first-check rules](skills/thoth-sage/GUIDE.md#first-check-accountability). Switch to **Last 30 Days** or **All Time** for historical context. Sage checks assignment IDs against the goal roster and requires a first result or a reason for the gap. Vizier supplies the dispatch list. Work outside Thoth remains unobserved.

**Adaptive Coaching** targets a specialist's recent setbacks and checks subsequent lesson use. **Collective Intelligence** compares matched work across team combinations, skills, models and instruction changes. Main receives aggregate counts from eligible projects. Shared lessons still require review.

Did a change pass its first check? Did a specialist apply a lesson or need the same correction twice? Vizier starts a record with the usual brief. Sage links the checks, revisions, observed role outcomes and final result. **First Pass** counts passes out of known first checks. **Coverage** tells you how much work had a first check recorded. Missing evidence stays unknown.

The **Project Dashboard** and **Main Dashboard** share an Obsidian and Gold design with dark and light modes. Main shows aggregate counts across eligible projects on this computer at `~/.thoth-sage/order.html`. It includes Main's own work and eligible outcomes from projects using private contribution mode. Separately, the impact report pools future outcome counts from projects that opt in. Project names and task details stay out of the comparison. [See the Performance Ledger](skills/thoth-sage/GUIDE.md#performance-ledger) for capture, eligibility and privacy controls.

Open `.thoth/local/mastery.html` after a writable Sage checkpoint. Start with **Overview** for the recommended next step. Check the first and final results together. An assignment that needed a second attempt can still finish correctly. Expand recent activity and the seven-day charts when you need them. The [two private dashboards](skills/thoth-sage/GUIDE.md#two-private-dashboards) work offline.

| Developer Question | Where to Look |
| --- | --- |
| Which handoff or independent review needs checking? | **Specialists** shows assignments, handoffs and review evidence. |
| What took more than one attempt? | **Quality** groups reported causes. Expand Recent Verification to inspect the checks. |
| Is similar work going better? | **Performance** compares two sets of five checked assignments with the same specialist, task, risk and known model. Main shows pooled weekly results and the contributing project count. |
| Did a lesson hold up on a later assignment? | **Library** shows reuse. **Academy** separates practice from project results. |
| Can I trust the cost figures? | **Costs** shows how many assignments reported time and tokens. Parallel assignments may overlap. |

Before substantive work, Sage gives each participating specialist a short brief with a role-specific toolkit and relevant experience. A high-risk assignment calls for independent review. A setback can prompt a practical trial. Earning Master takes a passing trial and three independently reviewed assignments, including an exception and a change in conditions.

The **Library of Thoth** separates shared practices, project knowledge and personal preferences. You decide which preferences may follow you across projects using your local journal. Private note text stays out of the dashboard. The [Sage Guide](skills/thoth-sage/GUIDE.md#specialist-mastery) covers approvals, review evidence, exercises and controls. Existing projects receive the workflow through a reviewed `$thoth update` with Sage selected.

## Continuous Professional Development

Even a one-afternoon project can teach the Order something. Sage reviews each recorded task locally, follows corrections into the next assignment and summarizes the team's work at milestones and goal completion. Early coaching begins with the first observation. Formal comparisons still require ten comparable outcomes.

Sage checks accumulated activity and the previous active day at ordinary checkpoints. Weekly and monthly reviews cover longer-term trends and instruction health. The [development guide](skills/thoth-sage/GUIDE.md#continuous-professional-development) explains how short projects work, how to read a retrospective and how to control evaluation costs.

Routine reviews make no model calls. With an authorized provider, Sage prioritizes relevant exercises and reserves 10,000 tokens before starting a pair. It admits at most one automatic pair per project and two across a shared local journal in 24 hours. Actual usage can differ from the estimate.

## Academy of Thoth

What happens when a specialist learns a rule and the next project has an exception? The [Academy of Thoth](skills/thoth-sage/GUIDE.md#academy-of-thoth) gives each member of the Order two cases where one fact changes the right answer. Gatekeeper might approve a release on one set of evidence and stop it on the other. Sage gets tested too.

With Sage enabled, each specialist's private PERFORMANCE.md includes an individual development plan, a portfolio of examples and feedback from practice. Sage follows a lesson from the first observation through validation, review and retirement. Related specialists get a practice suggestion tailored to their own role. Project histories stay local.

Sage checks instruction growth and compares outcomes across similar tasks. It keeps practice results separate from evidence of improvement on real work. Fresh trials need an authorized host. [Read the coaching guide](skills/thoth-sage/GUIDE.md#individual-plans-and-portfolios) for evaluation details, privacy controls and limitations.

## Automatic Sage Reviews

When a project selects Sage and permits local measurements, Vizier uses [automatic checkpoints](skills/thoth-goal/references/coordination.md#automatic-sage-checkpoints) during ordinary work. Sage checks trends after ten comparable measured outcomes, handles due weekly and monthly reviews on the next checkpoint and flags changes for investigation. A scheduled host can also request these reviews. The installer does not create background tasks. A host that skips the instructions can miss an observation.

Use the [Sage guide](skills/thoth-sage/GUIDE.md#automatic-task-review) to verify status or disable automation. Suggest keeps new candidates local until approved. Only Private permits automatic bounded contributions to an available local Main inbox. Automation never grants permission to collect chat history, run paid experiments or publish suggestions.
