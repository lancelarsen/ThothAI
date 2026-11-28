param([Parameter(Mandatory=$true)][string]$ProjectRoot, [string]$CacheRoot)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath $ProjectRoot).ProviderPath
$launcher = Join-Path $env:SystemRoot 'py.exe'
$argsForPython = @()
if (Test-Path -LiteralPath $launcher) {
    $argsForPython += '-3'
} else {
    $launcher = (Get-Command python.exe -CommandType Application -ErrorAction Stop).Source
    if ($launcher.StartsWith($project.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Use the same trusted Python installation as the Codex skill installer.'
    }
}
$argsForPython += @('-I', (Join-Path $PSScriptRoot 'bootstrap.py'), '--project', $project)
if ($CacheRoot) { $argsForPython += @('--cache', $CacheRoot) }
& $launcher @argsForPython
exit $LASTEXITCODE
