# Thoth Doctor

## Private Recovery Files

On physical installations, Doctor checks the local ignore rule under the workspace lock. It checks Git for indexed private paths and verifies that Git ignores the routing marker. Missing or conflicting rules, indexed files and inconclusive checks require attention. Doctor leaves files and the Git index unchanged.

For a missing rule, verify the existing project, storage and identifiers before an authorized repeat of `setup init`. Preserve conflicting files for review. An ignore rule cannot remove tracked content, prevent forced staging or establish whether a previous commit exposed data. Review those cases separately.

Owner: Coordinator. Read when diagnosing installation state, tracked-file drift, project guidance, or pending recovery work. The [doctor skill](../skills/thoth-doctor/SKILL.md) supplies the complete agent procedure; the [CLI](../packages/cli/src/doctor.ts) calls the setup wrapper and [diagnostic reader](../packages/setup/src/diagnostics.ts) for bounded mechanical observations within the scope below.

## Agent Procedure and Helper Scope

An ordinary `$thoth doctor` request selects the skill's complete review: tracked installation, configured sources and current host catalog when available, mechanical document checks, and a separate source-backed semantic review of project guidance. Install and update use the same completion checks. Older helpers retain their narrower supported modes; the agent reports unavailable modes and can perform a labeled manual document inspection without replacing the helper.

The CLI has no semantic model turn and performs no repairs. Its exit status covers only the requested mechanical scopes. The agent must report installation health, configured-source/catalog evidence, document mechanics, semantic review, memory readability and coverage when checked, and exercised behavior separately. Healthy installed bytes and preserved guide hashes do not establish current, consistent instructions. Catalog visibility does not establish activation.

The [project guidance review](../skills/thoth-review/references/review-modes.md#project-guidance-review) checks mapped topics and ownership, source-backed contradictions, stale commands, consequential CODEMAP omissions, links, and the separation of current requirements from historical evidence. It records reviewed paths, source identity, findings, and unresolved claims. Missing or intentionally removed project-owned guides are coverage findings, not permission to restore a template. A code/contract disagreement requires evidence about which is wrong; implementation alone cannot supersede approved policy.

Diagnosis stays read-only unless the user requests fixes or existing authorization covers them. The [authorized repair procedure](../skills/thoth-review/references/review-modes.md#review-and-verify-authorized-repairs) identifies exact corrections and evidence before editing, respects ownership and unrelated work, then repeats affected mechanical checks and semantic review. Managed changes retain their normal setup, sync, and recovery boundaries. No diagnosis or repair reseeds memory, replaces the store, deletes retained history, or fabricates provenance. Memory readability is distinct from expected decision coverage; a seed-only or empty record set needs evidence of missing promised records before it is a defect.

## Command and Effects

`thoth doctor --project <directory> --storage <existing-external-directory> --json` selects an existing installation and its established private storage. It does not initialize missing state, launch Codex, run application commands, change host trust, or repair files. The existing-only [physical workspace](../packages/transactions/src/workspace.ts) acquires its normal guards and opens SQLite; supported database recovery can have storage effects, so diagnosis is not a blanket promise of zero writes anywhere.

The command emits a schema version 1 envelope with `command: "doctor"`, `action: "doctor"`, `status: "diagnosed" | "failed"`, nullable transaction ID, limitations, and diagnosis or error details when available. A diagnosed result means inspection returned, not that every capability works. Exit 0 requires the nested diagnosis to be healthy or consistently detached within its tracked-installation scope; actionable findings, unavailable checks, or operational failure exit 1. Invalid invocation exits 2 through the CLI error envelope. Detached reporting is part of the new acceptance scope described below.

## Evidence Boundary

The nested diagnosis has schema version 1, scope `tracked-installation-artifacts`, installation status/summary, pending transaction IDs, findings, capability limits, and `changed: false`. Its overall status is `healthy`, `detached`, `attention-required`, `recovery-required`, `not-installed`, or `unknown`. Installation status distinguishes installed, detached, initialized, missing, and unknown state. Unavailable pending-receipt enumeration is represented separately from an empty list. A public workspace-open failure can instead return a failed envelope without a diagnosis.

Unknown or unsupported findings take precedence in the overall status. Otherwise pending transactions require recovery; missing or only initialized installation state is not installed; managed/routing drift, absence, or conflict requires attention. Healthy means none of those conditions was observed within tracked scope. Individual findings remain visible when the overall status is unknown.

Findings contain a path when relevant, kind, status, code, fixed explanatory message, and expected/observed hashes where applicable. They do not return project file bodies or private journal payloads. The diagnostic operation uses one workspace lock and makes no repair or journal-replay request. Capability fields remain explicit: host execution, skill activation, and native-agent activation are unknown, and exercise is not run.

`diagnoseInstallation` rechecks tracked file identity/hash, installation digest/root binding, and pending IDs before returning. Changed or unrepeatable observations become unknown. This detects changes during the check; it is not an atomic snapshot of the whole project or a guarantee against later edits. A null managed baseline represents expected absence, which is healthy only while that path remains absent.

Doctor uses protected installation state, observed tracked files, owned routing scope, and pending receipts. Managed baselines describe expected installed bytes. Project-owned documents have no managed content baseline, so current edits or deletion must not be classified as template corruption or automatically restored. Routing checks apply to the recorded owned block and ignore unrelated exterior text. A recorded routing removal remains deliberate; ambiguous markers are a conflict, while unsupported mixed ownership without a known scope remains unknown.

Unavailable state, unsupported file observations, and malformed evidence remain explicit. A visible project pin or routing file cannot stand in for an unavailable private ownership record. Do not initialize replacement state to obtain a result. When prerequisites prevent the command from running, the skill can continue permitted bounded inspection of accessible files and prior evidence, clearly labeled separately from trusted installation checks.

Host activation and execution are unknown or not run by the ordinary command. Provider metadata/semantic compatibility, helper/runtime identity, authority-map validation and content outside tracked scope, untracked paths, and complete capture are also unverified in that mode. The optional scopes below add only their reported observations. A healthy tracked installation is compatible with an unusable host runtime. A retained development trial demonstrated that explicit skill selection and a running service did not establish successful source access or planning.

## Findings and Next Actions

Report concrete observations, their evidence, preserved project choices, unperformed checks, and the next useful action. Keep diagnostic output separate from repair results. The command itself performs no repair; existing user authorization may cover a subsequent workflow without requiring another confirmation.

Pending receipts route to setup status/resume/rollback with the same project, storage, and transaction ID. Those recovery commands do not require Codex. After cleanup uncertainty, let the prior worker exit before recovery and preserve the ledger and retained slots. Current setup configuration changes use reviewed setup; eligible changed helper versions use the [sync workflow](../skills/thoth-sync/SKILL.md). Application-code fixes use the project's normal implementation and review workflow.

The [detach implementation](../packages/detach/src/index.ts) adds detached installation/overall status and a residue report, with scoped runtime evidence. Private detached intent is checked independently of editable marker bytes. With intact marker and controls, no pending receipt, and repeatable observations, detached diagnosis exits 0 without claiming host deactivation. Drift, unavailable checks, and pending recovery retain their existing precedence. Released project-owned files are preserved; dormant control baselines still support drift findings. Never repair a missing detach marker by reenrolling the project.

## Verification

Checks must distinguish unchanged managed content, drift, missing files, project-owned content/deletion, owned routing changes, unsupported observations, and pending recovery. Exercise preservation and existing-only refusal against actual files, with no automatic repairs or host launch. Separately evaluate skill selection, procedure compliance, and actual host execution; metadata validation and listed availability do not prove those behaviors.

Procedure evaluation must also distinguish a clean mechanical result from unresolved semantic findings, preserve an inspection-only request, carry authorized repairs through rechecks, and retain unresolved decisions without inventing their answers. Include generic examples of stale feature guidance, command claims, missing navigation, broken provenance links, and historical test evidence. Fixtures must not encode one application's names or expected strings as universal policy.

## Configured Capability Inspection

This extension has bounded development test and package evidence. Remaining lifecycle and host limits are stated below; private development records are not published here. The ordinary CLI mode retains the version 1 behavior described above.

```text
thoth doctor --project <directory> --storage <existing-directory> --capabilities --json
thoth doctor --project <directory> --storage <existing-directory> --capabilities --host codex --codex-executable <absolute-exe> --codex-home <directory> --json
```

The host options are one required group and are valid only with --capabilities. Offline inspection launches no host. Explicit Codex inspection uses the restricted review transport for configuration and skill-catalog reads, without a model turn or provider execution. Normal host startup can initialize host storage and configured integrations. Neither mode reads conversations, repairs files, or initializes replacement private state.

The extension returns a version 2 envelope containing the existing tracked diagnosis, a separate configured-source diagnosis, fixed-code errors, limitations, and acceptableForExit. Exit 0 requires a healthy tracked installation with verified configured sources, or a consistently detached installation with dormant configuration. Pending recovery, incomplete coverage, unavailable evidence, detected changes, and failed cleanup return exit 1. Invocation errors remain exit 2. Unknown task prerequisites and untested activation remain visible even when source checks pass.

### Authority and Source Checks

Private managed manifest and helper-pin baselines supply expected identity. Validate installation binding, manifest digest, package/bundle identity, and supported profile before interpreting resources. Editable project controls never supply authority or an executable locator. Manifest 6 records all eight capabilities; manifest 5 covers writing with seven unrecorded capabilities; manifest 4 has no default configuration. Unsupported or malformed records remain distinct from absent configuration.

For packaged procedures, compare installed managed resources with their retained selected hashes. A newer diagnosing helper's source bytes are not the installed baseline. Measure only the already running helper and report its agreement or difference separately from resource drift. A matching digest does not establish publisher authenticity or loaded-code integrity.

Portable reused-provider records omit machine paths. Offline inspection therefore reports them as unlocated. Explicit host inspection requires an unambiguous enabled catalog match before reading the entrypoint and declared companions. Distinguish absent, disabled, ambiguous, changed, and unreadable sources. Catalog/configuration errors or incomplete evidence must not become proof of absence. Exact source agreement does not renew semantic compatibility; that remains not reassessed. Neither catalog visibility nor configured selection proves activation.

### Freshness, Lifecycle, and Privacy

Pending receipts or unavailable private binding prevent dependent checks and host launch. Detached intent keeps configuration dormant, including when the live marker has drifted; do not reenroll or require released resources to remain managed.

Recheck private generation, pending receipts, tracked controls, selected resources, and any observed host catalog/configuration before accepting the result. Changed or unrepeatable evidence cannot yield acceptableForExit. These repeated observations detect observed changes, not an atomic whole-machine snapshot.

Report bounded fixed messages, validated relative resource paths, hashes, and scoped statuses. Exclude provider text, absolute provider locations, raw host configuration, server errors, and helper location hints. Enforce a complete bounded result rather than silently truncating findings. Tool execution, write access, browsing, and other task prerequisites remain unknown unless a specific permitted observation supports a narrower statement.

Cleanup failures retain the fixed host-cleanup-unconfirmed code and failed exit policy. Optional cleanup metadata may describe only locally detected categories: forced-deadline, nonclean-exit, protocol-failure, termination-unconfirmed, or unknown, plus the first recorded failure category. Accept that metadata only from the local protocol's trusted error identity; arbitrary exceptions, forged fields, and server messages remain unknown. These categories identify client observations, not the cause inside Codex. A later clean probe does not retrospectively classify an earlier generic failure. Keep cleanup deadlines and failure behavior independent of this reporting extension.

The selected Codex review transport allows up to 45 seconds for graceful shutdown after stdin EOF, then up to two seconds to confirm termination if forcing is required. Forced termination remains a failure even when the process closes. These separate bounds accommodate observed clean shutdown beyond the former two-second grace; they do not guarantee cleanup or identify why the host was slow. Request and output bounds remain unchanged.

Verification must include ordinary-version compatibility, malformed host-option groups, private versus editable controls, legacy coverage, changed companions, catalog ambiguity/errors, stale observations, pending/detached host suppression, output privacy, and real project/knowledge preservation. A matching synthetic fixture alone does not establish the explicit Codex path or measured package behavior.

## Mechanical Document Inspection

The [document diagnostic reader](../packages/setup/src/document-diagnostics.ts) adds explicit `--documents` inspection. It can run alone or with `--capabilities`; the existing complete host-option group still requires `--capabilities`.

```text
thoth doctor --project <directory> --storage <existing-directory> --documents --json
thoth doctor --project <directory> --storage <existing-directory> --documents --capabilities --host codex --codex-executable <absolute-exe> --codex-home <directory> --json
```

This mode returns a version 3 envelope with the tracked diagnosis, a separate `documents` result, scoped coverage, and `acceptableForExit`. Configured-source output remains separate when requested. The nested document result has schema version 1, scope `mapped-authorities-and-managed-markdown`, an installation digest, findings, limits, `changed: false`, and `semanticReview: "not-run"`. Its status is `checks-passed`, `attention-required`, `unavailable`, `skipped`, or `dormant`. The CLI never changes the semantic field to passed; the agent's source-backed review is separate evidence.

The selected paths come from the privately retained, validated manifest authority map and installed managed Markdown resources. The map must cover the agreed topics with valid ownership and resolved paths or explicit inapplicability. Editable project copies do not establish ownership. Reads observe discovery exclusions, private paths, nested-repository boundaries, and the project filesystem boundary. Unknown, excluded, unsafe, unsupported, and unreadable targets are not reported as missing.

Mechanical checks inspect Markdown link and image targets, reference definitions, heading anchors, and supported explicit HTML anchors. They report local document/link counts, skipped external URLs, and whether coverage is complete. External URLs are not fetched, project commands are not run, and the check does not assess arbitrary prose, source-map completeness, or product correctness. Read and result bounds remain explicit in the implementation and output; exhaustion cannot produce a pass.

Document checks require a healthy tracked installation without pending transactions. Otherwise they are skipped; detached state keeps them dormant. Repeat observations detect changed inputs, and combined diagnostic scopes must describe the same private installation digest. Unavailable or inconsistent evidence prevents acceptance. These checks do not provide an atomic snapshot of the whole project or a guarantee against subsequent edits.

Exit 0 requires the requested installation/configured-source checks to pass and documents to be `checks-passed` or consistently dormant for a detached installation. Findings, unavailable/skipped checks, mismatched observations, and failures return exit 1; invalid invocation remains exit 2. A zero exit does not imply semantic review, repaired guidance, or host activation. Project-owned edits and deliberate deletion retain their ownership semantics even when they produce a document-coverage finding.

Verification must cover missing mapped guides, broken local targets and anchors, supported Markdown forms, excluded and unsafe paths, observation changes, bounds, private-versus-editable mappings, pending/detached behavior, combined-scope identity, and unchanged default CLI compatibility. A package and a real project trial require their own evidence beyond parser fixtures.
