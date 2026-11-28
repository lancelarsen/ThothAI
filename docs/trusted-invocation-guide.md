# Use a Trusted Thoth Invocation

Use this guide to register a trusted Windows helper and bind it to your project.

The launcher records an operator-selected helper and its tools, checks their identities before later execution, and runs supported Thoth commands. Registration does not install Thoth in a project, authorize a change or activate a host skill.

## Select the Trusted Tools

Obtain these paths and identities through your reviewed operator or host context. Do not take executable locations from an editable project file or search for a convenient package and run it.

| Input | Required Selection |
|---|---|
| Launcher | A trusted external package containing `dist/packages/invocation/src/main.js` and its published registry guard |
| Launcher Node | An explicitly trusted Windows x64 Node executable, version 24.22.3 or later within major 24 |
| Target Node | The selected helper's Node executable and its actual SHA-256 |
| Helper | An external helper package root and its reviewed helper pin digest; the package must support this invocation protocol |
| PowerShell | An explicitly selected `pwsh.exe` and its actual SHA-256 |
| Git | An explicitly selected Git executable and its actual SHA-256; select the reviewed executable, not a same-name PATH candidate |
| Guard Runtime | An explicitly trusted .NET root containing `shared\Microsoft.NETCore.App\10.0.15`; this checkpoint requires that exact Windows x64 framework version |
| Registry | A new, explicitly selected external local NTFS directory, or the existing registry you intend to reuse |

The launcher Node and target Node may be the same reviewed executable. The guard's .NET root is a separate launcher input; it is not selected by the registered helper. The launcher uses its own guard to check registry ownership and file access. `status` can execute that guard, but does not launch the registered Node, helper, PowerShell or Git.

Registration authorizes an initial execution of the selected helper's fixed `helper --json` inspection. The launcher measures the helper package and its dependency files before and after that inspection. A hash confirms byte identity; it does not establish that an arbitrary program is trustworthy. The initial trust decision must precede registration.

Keep the registry, launcher, helper, runtimes and dependency roots outside project and storage destinations. Their directories must also be separate from writable temporary and host profile roots used by an operation. Unsupported links, permissions or overlapping roots are refusals, not requests to repair those locations automatically.

## Prepare the Registration Request

Every value in angle brackets below is a placeholder. Replace it before use. Hash placeholders are deliberately not valid hashes: use the actual reviewed lowercase 64-character SHA-256 or helper pin digest. Windows paths must be absolute and normalized; JSON requires doubled backslashes.

Save this JSON outside the target project as your registration input:

```json
{
  "schemaVersion": 1,
  "recordType": "invocation-registration-request",
  "bindingId": "<binding-id>",
  "node": {
    "executable": "<absolute-target-node-path>",
    "expectedSha256": "<reviewed-node-sha256>"
  },
  "helper": {
    "root": "<absolute-helper-package-root>",
    "expectedPinDigest": "<reviewed-helper-pin-digest>"
  },
  "powershell": {
    "executable": "<absolute-pwsh-path>",
    "expectedSha256": "<reviewed-powershell-sha256>"
  },
  "git": {
    "executable": "<absolute-git-path>",
    "expectedSha256": "<reviewed-git-sha256>"
  },
  "association": null
}
```

Choose a binding ID of 1 to 64 lowercase letters, digits or hyphens, starting with a letter. Windows device names are refused. Use a new binding ID for a different reviewed selection; keep the old binding and tools for recovery.

For a binding restricted to one project and storage location, replace `null` with:

```json
{
  "projectRoot": "<absolute-project-root>",
  "projectId": "<project-id>",
  "checkoutId": "<checkout-id>",
  "storageRoot": "<absolute-private-storage-root>"
}
```

Use the actual established IDs for an existing installation. For an authorized first setup, use the intended IDs and roots. The current launcher requires selected project and storage directories to exist as ordinary canonical directories; `setup init` creates the bound setup state within those selected locations. This association constrains later commands; it neither creates the roots nor proves an installation exists. `null` leaves the binding reusable across supported destinations, which the launcher still checks before execution.

## Register and Inspect the Binding

These examples use PowerShell argument passing, including paths with spaces. Fill the variables from the trusted selections above. `$InvocationEntry` is the full path to the launcher's `dist\packages\invocation\src\main.js`.

```powershell
$LauncherNode = '<absolute-trusted-launcher-node-path>'
$InvocationEntry = '<absolute-launcher-main.js-path>'
$GuardDotnetRoot = '<absolute-trusted-dotnet-root>'
$Registry = '<absolute-registry-root>'
$BindingId = '<binding-id>'
$RegistrationFile = '<absolute-registration-json-path>'

Get-Content -Raw -LiteralPath $RegistrationFile |
  & $LauncherNode $InvocationEntry register --registry $Registry --guard-dotnet-root $GuardDotnetRoot
```

A successful result reports `status: "registered"` and a `bindingDigest`. Retain the input and returned result in your private operational evidence. The first registration reports `targetExecuted: true`. Repeating the exact request against an intact matching binding reports `reused: true` and `targetExecuted: false`.

Inspect the binding without launching the selected tools:

```powershell
& $LauncherNode $InvocationEntry status --registry $Registry --guard-dotnet-root $GuardDotnetRoot --binding $BindingId
```

Read the complete response. `registration: "valid"` means the retained record validates; `identity: "matching"` means the selected files currently match. `projectState: "not-inspected"` means this did not inspect the installation. Missing, changed, incomplete or unsupported results require investigation. Status does not initialize or repair a registry.

## Run a Supported Helper Command

Use a fresh run ID for each deliberate invocation. The literal `--` separates launcher options from helper arguments. Pass each helper argument separately; do not pass a shell command string or the launcher's reserved `--native-*` options.

For an existing installation, this example asks the registered helper for setup status:

```powershell
$ProjectRoot = '<absolute-project-root>'
$StorageRoot = '<absolute-private-storage-root>'
$RunId = 'check-' + [guid]::NewGuid().ToString('N')

& $LauncherNode $InvocationEntry run --registry $Registry --guard-dotnet-root $GuardDotnetRoot --binding $BindingId --run $RunId -- setup status --project $ProjectRoot --storage $StorageRoot --json
```

Output is the helper's output. Inspect its result as well as the exit code. The default deadline is five minutes. `--timeout-ms` goes before the separator and accepts up to one hour; extending the deadline does not establish permission for the operation.

The launcher forwards stdin for supported request-based commands. For example, pipe the exact reviewed setup request into a `run` whose helper arguments include `setup review`, `--request-stdin`, the project and storage selectors, and explicit `--codex-executable` and `--codex-home`. Use the [setup workflow](../packages/contracts/src/setup-workflow.ts) for the full request and review/apply sequence. First setup still requires explicit `setup init`; registration does not substitute for it. Updates follow the [versioned sync workflow](../packages/cli/src/sync.ts).

The launcher supplies the selected PowerShell and Git paths directly. It does not use ambient PATH to choose either tool. Its child environment rejects Node preload and module-lookup overrides, requires valid Windows and temporary directories, and forwards only the supported environment fields. Codex operations additionally require explicit host paths and validated profile directories. It does not forward arbitrary API keys, gateway settings or project `.env` files. A missing supported channel is a reported gap, not permission to inherit everything from the calling shell.

## Inspect an Interrupted Run

Retain the original run ID and any helper transaction or operation ID. Inspect the invocation record first:

```powershell
& $LauncherNode $InvocationEntry status --registry $Registry --guard-dotnet-root $GuardDotnetRoot --binding $BindingId --run $RunId
```

Check `issues`, including `run-unresolved` or `run-missing`. A matching tool identity, or even status exit code 0, does not prove that the requested helper operation completed. The current status response does not present the helper's task outcome; retain its original output and consult its own status or receipt.

An intent without a terminal outcome is unresolved even if no PID was saved: the child might have started before the PID record was published. The same run ID cannot be relaunched. Changing the ID is not a safe way to repeat an uncertain mutation. A timeout or termination request also does not prove that every descendant stopped.

Once the original process state is established, use a new run ID for the appropriate existing helper inspection or recovery operation. For setup, inspect `setup status` with the same project and storage, then use the saved transaction ID with `setup resume` or `setup rollback` as appropriate. Recovery uses its retained receipt and checks for later edits. Keep private storage, invocation records, old helpers and runtimes intact.

An interrupted registration may finish publication from exact complete retained evidence without executing the helper again. Partial, conflicting or unresolved registration records can instead refuse with `registration-incomplete` or `registration-unresolved`. Preserve them for diagnosis; do not delete records or change the binding ID merely to force another execution.

## Pass the Invocation to a Fresh Agent

Supply the trusted launcher Node, launcher entrypoint, .NET root, registry and binding ID through the current operator or host context. Also supply the authorized task, project/storage selectors and any saved receipt or unresolved run ID. An editable project note can explain this procedure or name a binding, but cannot establish trust in an executable path.

There is no automatic Desktop locator, global alias, runtime download or skill installation in this procedure. Registering a newer helper does not update the project. The installed private pin and baseline remain authoritative, and receipt recovery can require a compatible retained executor rather than the newest one. See the [helper binding contract](../packages/binding/src/index.ts).

The checks cover the selected executables and recorded helper files. They do not authenticate publishers, attest every Git/PowerShell/.NET or operating-system library, or prevent all same-user/admin replacement between measurement and execution. Keep those limits separate from the actual package-specific checks recorded in the handoff.
