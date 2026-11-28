# Set Up, Update and Detach a Project

Owner: Coordinator. This guide covers the private Windows/local NTFS workflow. It assumes an operator has selected trusted tools and authorized the intended project change. It does not install a public package, grant Codex project trust or prove that installed skills run automatically.

Use this guide for the operation sequence; use the linked contracts for full request schemas. Examples contain placeholders, not ready-to-run credentials, paths or hashes. Retained pilot examples near the end are observations, not inputs to copy into another checkout.

## Prepare the Invocation

Follow the [trusted invocation guide](trusted-invocation-guide.md) to select supported Node, PowerShell, Git, the launcher and helper, the exact guard runtime, and an external registry. Register a binding associated with the intended project/storage and logical project/checkout IDs. The selected ordinary project and storage directories must already exist. Each checkout needs its own bound state; do not copy another checkout's private vault or local controls.

The examples below reuse the registered invocation variables from that guide. Run them in the selected supported PowerShell. Set these additional values from the reviewed operator context, using canonical absolute Windows paths with backslashes; an absolute forward-slash spelling can still be refused:

```powershell
$ProjectRoot = '<absolute-project-root>'
$StorageRoot = '<absolute-external-storage-container>'
$ProjectId = '<logical-project-id>'
$CheckoutId = '<checkout-id>'
$CodexExecutable = '<absolute-reviewed-codex-executable>'
$CodexHome = '<explicit-codex-home>'
$Call = @('run', '--registry', $Registry, '--guard-dotnet-root', $GuardDotnetRoot,
          '--binding', $BindingId)
```

Every invocation below generates a fresh launcher run ID. Retain that ID, the input, stdout/stderr, exit/close evidence and any returned transaction ID in private operational evidence. Assign mutation run IDs to named variables before invoking them, as shown for apply below. If a call becomes uncertain, stop at [Recover the Original Transaction](#recover-the-original-transaction). A fresh ID is for a new deliberate operation, not a way around an unresolved one.

Execute each operation separately and inspect its immediate exit and recorded closure before continuing. PowerShell can continue after a native command returns nonzero; a later successful command does not establish that the earlier one succeeded. Do not paste several lifecycle operations as an unattended sequence.

Commands after the literal `--` are helper arguments. Do not supply the launcher's reserved native-tool prefix yourself. Review/apply can start the selected Codex host and its configured services; they do not request a model turn. Existing trust and host capability must be verified, not granted silently to make review pass.

## Set Up an Empty Project

Suppose a new project has no useful guides yet. Discovery should interview its owner about purpose, users, constraints, design, architecture and workflow, and inspect any starter files. Ask only for missing consequential decisions. The [discovery procedure](../skills/thoth-discover/SKILL.md) produces a source-backed assessment and proposed documents; it does not apply installation.

Within the authorized setup, initialize the new binding before taking the final discovery inventory:

```powershell
& $LauncherNode $InvocationEntry @Call --run ('init-' + [guid]::NewGuid().ToString('N')) -- setup init --project $ProjectRoot --storage $StorageRoot --project-id $ProjectId --checkout-id $CheckoutId --json
```

Require `initialized` and no pending transaction. This creates controls/private state, not guides or skills. Refresh inventory after initialization so the request describes the current project.

Have the agent prepare a complete setup workflow JSON outside the checkout, using [discovery records](../skills/thoth-discover/references/records.md) and the [setup workflow contract](../packages/contracts/src/setup-workflow.ts). There is no generic one-command interview-to-install wizard in this guide. The request needs real evidence and decisions; do not fabricate an inventory digest or copy a test factory's host identity.

For requested independent specialists, the outer request is version 4:

| Field | Preparation |
|---|---|
| `schemaVersion`, `recordType` | `4`, `setup-workflow-request` |
| `setup` | A valid versioned setup request containing the current assessment and retained answers |
| `taskId`, `routingPath` | The actual setup task and reviewed instruction path, commonly `AGENTS.md` |
| `roleMode` | `delegated` |
| `baseline` | Reviewed full default profile, using the [default capability contract](../packages/contracts/src/default-baseline.ts) |
| `documents` | Exact `{path, content}` drafts; content uses SHA-256 and base64 bytes as specified by the contract |

Version 4 requires a source-backed, required Coordinator `host-delegation` binding. Unknown child-agent capability cannot be replaced by an assertion or silent role pass. Custom native role wrappers are a separate capability. Existing versions 1-3 retain their explicit role-pass meanings; do not relabel those as independent specialists.

Review the complete request:

```powershell
$WorkflowFile = '<absolute-reviewed-workflow-json-path>'
Get-Content -Raw -LiteralPath $WorkflowFile |
  & $LauncherNode $InvocationEntry @Call --run ('setup-review-' + [guid]::NewGuid().ToString('N')) -- setup review --project $ProjectRoot --storage $StorageRoot --codex-executable $CodexExecutable --codex-home $CodexHome --request-stdin --json
```

Require an eligible `reviewed` result. Read the full proposed files, authority choices, conflicts, host findings and limitations. Retain its exact `reviewDigest`. If review reports stale evidence or missing capabilities, correct those inputs and obtain a fresh review; do not hand-copy the clean subset into active instructions.

Apply the same authorized request with that digest:

```powershell
$ReviewDigest = '<exact-setup-review-digest>'
$ApplyRunId = 'setup-apply-' + [guid]::NewGuid().ToString('N')
Write-Output $ApplyRunId
Get-Content -Raw -LiteralPath $WorkflowFile |
  & $LauncherNode $InvocationEntry @Call --run $ApplyRunId -- setup apply --project $ProjectRoot --storage $StorageRoot --codex-executable $CodexExecutable --codex-home $CodexHome --request-stdin --expected-review $ReviewDigest --json
$ApplyExitCode = $LASTEXITCODE
if ($ApplyExitCode -ne 0) { throw "Setup apply did not succeed. Inspect original run $ApplyRunId before continuing." }
```

Confirm the original run is closed and the apply result is successful. Then inspect installed status:

```powershell
& $LauncherNode $InvocationEntry @Call --run ('setup-status-' + [guid]::NewGuid().ToString('N')) -- setup status --project $ProjectRoot --storage $StorageRoot --json
```

Retain the apply transaction ID. Verify installed version, validated private helper pin and no pending work. Inspect the actual generated files and preserved content. Status alone does not check file drift or skill activation. A separate authorized fresh-session exercise is needed to observe routing and actual specialist execution.

Only after successful status confirms installation and no pending transaction, run Doctor against that established installation to check tracked files and recovery findings:

```powershell
& $LauncherNode $InvocationEntry @Call --run ('doctor-' + [guid]::NewGuid().ToString('N')) -- doctor --project $ProjectRoot --storage $StorageRoot --json
```

Read the findings and limitations even if the command exits successfully. Ordinary Doctor does not launch Codex, run application tests or repair the project. Its [procedure](../skills/thoth-doctor/SKILL.md) separates tracked-file health from configured capabilities and actual host execution.

## Adopt Thoth in an Existing Project

For a project with `README.md`, an established workflow and application code, begin with those authorities and current edits. Discovery should reuse existing paths, distinguish facts from unresolved questions, and propose only missing guidance. A familiar filename does not make Thoth its owner.

If the project has never been initialized, use the same initialization and review/apply sequence above. Preserve the existing `AGENTS.md` exterior and inspect the proposed owned routing span. Keep project-owned documents project-owned. Do not replace a working workflow with a generic template or copy another project's learning/store to supply context.

If an installation already exists, inspect its supported `setup status` using the established storage. Missing/corrupt controls, mismatched roots or an inaccessible vault require diagnosis, not `setup init` as repair. Recover pending transactions before another change. Use [reviewed update](#apply-a-reviewed-update) when changing the core release; ordinary setup is not a bypass for an installed/target pin mismatch.

For example, adopting Thoth into an existing task-board app should preserve its task terminology, UI language and contribution rules. Proposed agent charters can refer to those sources. Installation evidence does not prove the app builds, its UI is correct, or its deployment is authorized; retain those checks in the actual application task.

## Apply a Reviewed Update

Select and register the trusted target helper under a new binding, keeping the old helper/runtime for recovery. Set `$BindingId` to the target binding and rebuild `$Call` with that ID. Registration alone does not update the project.

Inspect current installed state and the selected target catalog:

```powershell
& $LauncherNode $InvocationEntry @Call --run ('installed-' + [guid]::NewGuid().ToString('N')) -- setup status --project $ProjectRoot --storage $StorageRoot --json
& $LauncherNode $InvocationEntry @Call --run ('catalog-' + [guid]::NewGuid().ToString('N')) -- sync catalog --json
```

Prepare the exact V1 request from those outputs and a refreshed workflow. This is a schema illustration; the workflow placeholder must be replaced by a real object, and all placeholders by observed values:

```json
{
  "schemaVersion": 1,
  "recordType": "sync-request",
  "projectId": "<installed-project-id>",
  "checkoutId": "<installed-checkout-id>",
  "taskId": "<update-task-id>",
  "expectedInstalledPinDigest": "<validated-installed-pin-digest>",
  "expectedTargetPinDigest": "<catalog-result-helperPin.digest>",
  "expectedCatalogDigest": "<catalog-result-catalogDigest>",
  "workflow": "<replace-with-complete-current-workflow-object>",
  "changes": { "modules": [], "assets": [] }
}
```

Empty changes preserve existing choices; they do not enable new optional modules. Use actual catalog IDs for deliberate changes. The [sync contract](../packages/cli/src/sync.ts) and [update procedure](../skills/thoth-sync/references/update-workflow.md) define compatibility and selection rules.

```powershell
$SyncFile = '<absolute-sync-request-json-path>'
Get-Content -Raw -LiteralPath $SyncFile |
  & $LauncherNode $InvocationEntry @Call --run ('sync-review-' + [guid]::NewGuid().ToString('N')) -- sync review --project $ProjectRoot --storage $StorageRoot --codex-executable $CodexExecutable --codex-home $CodexHome --request-stdin --json
```

Inspect merged files, preserved edits/deletions, removals, disabled modules and conflicts. A text merge needs semantic review. An overlap conflict must remain unapplied; resolve its meaning without discarding the user's edit and obtain a fresh review.

```powershell
$ReviewDigest = '<exact-sync-review-digest>'
Get-Content -Raw -LiteralPath $SyncFile |
  & $LauncherNode $InvocationEntry @Call --run ('sync-apply-' + [guid]::NewGuid().ToString('N')) -- sync apply --project $ProjectRoot --storage $StorageRoot --codex-executable $CodexExecutable --codex-home $CodexHome --request-stdin --expected-review $ReviewDigest --json
```

Verify status, target identity, local customizations and relevant learning/history. To check a no-change repeat, prepare a fresh request using the now-current installed pin and assessment, then review/apply it. Do not reuse a stale pre-update request or infer no change from matching version text alone.

## Recover the Original Transaction

If setup, sync or detach loses acknowledgment, retain the original launcher run ID and helper transaction ID. First inspect the launcher record using the [interrupted-run procedure](trusted-invocation-guide.md#inspect-an-interrupted-run), and establish the original process state. A timeout does not prove termination or absence of writes. Do not launch a competing mutation.

With a compatible retained helper and the same project/storage, inspect setup status to find pending receipts. Then choose one recovery action matching the intended outcome:

```powershell
$TransactionId = '<original-saved-transaction-id>'
& $LauncherNode $InvocationEntry @Call --run ('recovery-status-' + [guid]::NewGuid().ToString('N')) -- setup status --project $ProjectRoot --storage $StorageRoot --json

# Continue the original transaction when that is the intended outcome:
& $LauncherNode $InvocationEntry @Call --run ('resume-' + [guid]::NewGuid().ToString('N')) -- setup resume --project $ProjectRoot --storage $StorageRoot --transaction $TransactionId --json

# Alternatively, restore its eligible changes when rollback is intended:
# & $LauncherNode $InvocationEntry @Call --run ('rollback-' + [guid]::NewGuid().ToString('N')) -- setup rollback --project $ProjectRoot --storage $StorageRoot --transaction $TransactionId --json
```

Recovery uses the saved receipt, without a new semantic request or Codex host review. Verify final status and affected files afterward. Rollback can refuse later user edits; preserve them instead of deleting files or resetting private records to make it pass. Learning-index, learning removal and archive import have their own operation identities and recovery procedures in the [learning CLI](../packages/cli/src/learning.ts) and [history CLI](../packages/cli/src/history.ts).

## Detach and Keep Knowledge

Use an authorized detach to remove eligible generated assets and their owned routing span. Keep a compatible trusted executor outside the checkout. Detach retains edited instructions, project guides, curated learning, external history, dormant controls and recovery records. It neither erases history nor proves the host discarded cached instructions.

Obtain current `setup status --json` and the executor's `helper --json` through the selected binding. Require the installed pin status to be `validated`, then prepare:

```json
{
  "schemaVersion": 1,
  "recordType": "detach-request",
  "projectId": "<installed-project-id>",
  "checkoutId": "<installed-checkout-id>",
  "taskId": "<detach-task-id>",
  "expectedInstallationDigest": "<status-installation.installationDigest>",
  "expectedInstalledPinDigest": "<status-installation.installedHelperPinDigest>",
  "expectedExecutorPinDigest": "<executor-pin.digest>"
}
```

```powershell
$DetachFile = '<absolute-detach-request-json-path>'
Get-Content -Raw -LiteralPath $DetachFile |
  & $LauncherNode $InvocationEntry @Call --run ('detach-review-' + [guid]::NewGuid().ToString('N')) -- detach review --project $ProjectRoot --storage $StorageRoot --request-stdin --json
```

Inspect every disposition. For example, an unchanged managed Review skill can be removed while an edited Doctor skill remains as potentially discoverable residue. Record exact project/application, learning, archive and routing-exterior bytes before apply; do not exclude the whole storage container from preservation checks because its private installation ledger changes.

```powershell
$ReviewDigest = '<exact-detach-review-digest>'
Get-Content -Raw -LiteralPath $DetachFile |
  & $LauncherNode $InvocationEntry @Call --run ('detach-apply-' + [guid]::NewGuid().ToString('N')) -- detach apply --project $ProjectRoot --storage $StorageRoot --request-stdin --expected-review $ReviewDigest --json
```

Verify detached status, the original receipt, no pending transaction, removed assets and preserved content. The [detach procedure](../skills/thoth/references/detach.md) explains retained instructions and marker drift. A repeat needs a new request with current installation identity; expect `no-change` only when observed. Do not delete the marker or reinitialize to force reenrollment.

Use supported recall with the existing checkout/storage, and storage-only archive reads, to verify retained knowledge:

```powershell
$Role = 'scribe'
$Scope = '<exact-learning-scope>'
$ArchiveId = '<existing-archive-id>'
& $LauncherNode $InvocationEntry @Call --run ('recall-' + [guid]::NewGuid().ToString('N')) -- recall --project $ProjectRoot --storage $StorageRoot --project-id $ProjectId --role $Role --scope $Scope --query 'checkpoint' --json
& $LauncherNode $InvocationEntry @Call --run ('history-' + [guid]::NewGuid().ToString('N')) -- history list --storage $StorageRoot --project-id $ProjectId --archive-id $ArchiveId --json
```

Add `--history` to recall for historical rationale. Select an actual listed import ID and use `history read --storage ... --project-id ... --archive-id ... --import-id ... --view observations --json`; do not add `--project` to that storage-only command. The default list works with the retained .26 launcher; its source filter was added in .27. A preserved lesson can still have stale applicability if a dependency was removed. Current guidance, historical rationale and summary-only capture must remain distinct.

## Command Sources

Read the [setup CLI](../packages/cli/src/setup.ts), [sync CLI](../packages/cli/src/sync.ts), [detach CLI](../packages/cli/src/detach.ts) and [workflow parser](../packages/contracts/src/setup-workflow.ts) for the supported requests.
