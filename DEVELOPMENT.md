# Develop Thoth

## Runtime and Setup

Use Node 24.22.3 or a later release of Node 24. From the repository root, install the locked dependencies and compile the helper.

```powershell
npm ci --ignore-scripts
npm run build
npm test
npm run check:docs
```

## Native Invocation Guard Build

The developing trusted launcher additionally needs its native registry guard. A clean source checkout must generate it before packaging or launcher verification; `npm run build` compiles TypeScript only. The reviewed build profile uses .NET SDK 10.0.404, the installed win-x64 reference/apphost packs and framework 10.0.15. Select an already trusted SDK installation and its independently reviewed `dotnet.exe` SHA-256, then run:

```text
pwsh -NoProfile -File scripts/build-registry-guard.ps1 -DotnetRoot <trusted-sdk-root> -ExpectedDotnetSha256 <reviewed-executable-sha256> -SdkVersion 10.0.404
```

The script freezes and hashes the four native source inputs, pins SDK selection, publishes with an empty package-source list and fails if required local packs are absent. It downloads nothing. It retains build inputs/logs under `work/native-guard-builds`, normalizes compiler paths, verifies the fixed framework profile and copies only the four guard artifacts plus their manifest into the ignored `packages/invocation/native/windows/published` directory. It refuses unexpected generated occupants and restores the environment variables it changes. The entire selected SDK/runtime installation remains trusted build material; hashing its executable alone does not authenticate its libraries.

See the [trusted invocation guide](docs/trusted-invocation-guide.md) to register the helper, and the [project lifecycle guide](docs/project-lifecycle-guide.md) to configure the project.

## Maintain Role Entrypoints

Run `python scripts/generate-role-skills.py` after editing a canonical role charter or entrypoint template, and `python scripts/generate-role-skills.py --check` before publishing. Commit generated entrypoints and bundled charters for standalone skill installation. Keep shared behavior in `skills/thoth/references/role-routing.md`.
