# Thoth Commands and Roles

Type `$thoth` in the Codex composer to open the scrollable skill picker. Select **Thoth Commands** or send `$thoth help` to open this list in chat. Add your task after a skill name. Some workflows require a configured project or a compatible helper.

## Everyday Commands

| Command | What It Does |
|---|---|
| `$thoth install` or `$thoth-install` | Starts setup and its guided interview, then installs Thoth in the project. |
| `$thoth update` or `$thoth-update` | Reviews and applies the latest compatible Thoth update from the configured release source. |
| `$thoth interview [topic]` or `$thoth-interview [topic]` | Starts or revisits the project interview on its own. |
| `$thoth-plan <request>` | Interviews you where needed and turns a request into a plan. |
| `$thoth-goal <request>` | Carries approved work through implementation and verification. |
| `$thoth-review <change>` | Checks a change against project requirements and evidence. |
| `$thoth-learn <decision>` | Saves or updates project knowledge. |
| `$thoth-recall <question>` | Retrieves a past decision or its rationale. |

You can also use Codex's native `/plan` and `/goal` where the host and project support them.

## Other Commands

| Command | What It Does |
|---|---|
| `$thoth <request>` | Routes a project request to the appropriate workflow. |
| `$thoth help` or `$thoth-commands` | Shows this list and all eleven roles. |
| `$thoth-discover <scope>` | Inspects a project and identifies decisions needed for setup or planning. |
| `$thoth-doctor` | Diagnoses the project's Thoth installation. |
| `$thoth check for updates` | Checks for a newer release without applying it. |
| `$thoth-sync <update>` | Reviews a specific Thoth core or module update and applies it when authorized. |
| `$thoth-humanize <text>` | Revises prose while preserving its meaning and project voice. |
| `$thoth resume <task>` | Continues work from the current project and saved task evidence. |
| `$thoth detach from this project` | Reviews what detaching would remove or preserve. |

## The Order of Thoth

Scroll the `$thoth` picker for **Thoth Role** entries, or use one of these commands followed by your question or assignment.

| Role | Command | What It Handles |
|---|---|---|
| Sage | `$thoth-sage` | Report, health, benchmark, collect, contribute and review. |
| Vizier | `$thoth-vizier` or legacy `$thoth-chief` or `$thoth-coordinator` | Scope, assignments, and next steps. |
| Architect | `$thoth-architect` | System structure, interfaces, and boundaries. |
| Designer | `$thoth-designer` | UI, interaction patterns, and design guidance. |
| Builder | `$thoth-builder` or legacy `$thoth-developer` | Implementation, debugging, and code questions. |
| Inquisitor | `$thoth-inquisitor` or legacy `$thoth-qa` | Testing, verification, and acceptance criteria. |
| Archivist | `$thoth-archivist` or legacy `$thoth-documentation` | Project guides and references. |
| Scribe | `$thoth-scribe` | Decisions, rationale, and project history. |
| Researcher | `$thoth-researcher` | Sources, options, and relevant skills. |
| Watchman | `$thoth-watchman` or legacy `$thoth-security` | Permissions, sensitive data, and trust boundaries. |
| Gatekeeper | `$thoth-gatekeeper` | Release readiness, deployment, monitoring, rollback, and recovery. |
