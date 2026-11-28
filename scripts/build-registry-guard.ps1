param(
  [Parameter(Mandatory=$true)][string]$DotnetRoot,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedDotnetSha256,
  [ValidatePattern('^10\.0\.[0-9]+$')][string]$SdkVersion='10.0.404'
)
$ErrorActionPreference='Stop'
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$dotnet=Join-Path ([IO.Path]::GetFullPath($DotnetRoot)) 'dotnet.exe'
if((Get-FileHash -LiteralPath $dotnet -Algorithm SHA256).Hash.ToLowerInvariant() -ne $ExpectedDotnetSha256.ToLowerInvariant()){throw 'Selected SDK host digest differs'}
$build=Join-Path $repo ('work/native-guard-builds/'+[Guid]::NewGuid().ToString('N'))
$snapshot=Join-Path $build 'sources'
$published=Join-Path $build 'published'
New-Item -ItemType Directory -Path $snapshot | Out-Null
$paths=@('packages/invocation/native/windows/RegistryGuard.csproj','packages/invocation/native/windows/Program.cs','packages/invocation/native/windows/RootLease.Invocation.cs','packages/filesystem/native/windows/RootLease.cs')
$inputs=@($paths | ForEach-Object {@{path=$_;sha256=(Get-FileHash -LiteralPath (Join-Path $repo $_)).Hash.ToLowerInvariant()}})
foreach($entry in $inputs){
  $target=Join-Path $snapshot $entry.path
  New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
  Copy-Item -LiteralPath (Join-Path $repo $entry.path) -Destination $target
  if((Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant() -ne $entry.sha256){throw 'Source changed during snapshot'}
}
foreach($entry in $inputs){if((Get-FileHash -LiteralPath (Join-Path $repo $entry.path)).Hash.ToLowerInvariant() -ne $entry.sha256){throw 'Source changed while freezing build inputs'}}
$inputs | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $build 'source-inputs.json')
@{sdk=@{version=$SdkVersion;rollForward='disable';allowPrerelease=$false}} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $build 'global.json')
'<configuration><packageSources><clear /></packageSources></configuration>' | Set-Content -LiteralPath (Join-Path $build 'NuGet.Config')
$saved=@{}
$changed=@('DOTNET_CLI_HOME','DOTNET_CLI_TELEMETRY_OPTOUT','DOTNET_SKIP_FIRST_TIME_EXPERIENCE','DOTNET_NOLOGO','NUGET_PACKAGES')
foreach($entry in @(Get-ChildItem Env:)){if($entry.Name -match '^(DOTNET_|COMPlus_|CORECLR_|COR_|MSBUILD|NUGET_)'){$saved[$entry.Name]=$entry.Value;$changed+=$entry.Name;Remove-Item -LiteralPath ('Env:'+$entry.Name)}}
Push-Location $build
try {
  $env:DOTNET_CLI_HOME=Join-Path $build 'cli-home'
  $env:DOTNET_CLI_TELEMETRY_OPTOUT='1';$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE='1';$env:DOTNET_NOLOGO='1'
  $env:NUGET_PACKAGES=Join-Path $build 'nuget-packages'
  $actual=& $dotnet --version
  if($LASTEXITCODE -ne 0 -or $actual -ne $SdkVersion){throw 'Unexpected selected SDK version'}
  $actual | Set-Content -LiteralPath (Join-Path $build 'sdk-version.txt')
  & $dotnet publish (Join-Path $snapshot $paths[0]) --configuration Release --artifacts-path (Join-Path $build 'artifacts') --output $published --configfile (Join-Path $build 'NuGet.Config') "-p:PathMap=$build=/_/" 2>&1 | Tee-Object -FilePath (Join-Path $build 'publish.txt')
  if($LASTEXITCODE -ne 0){throw "Guard publish failed; inspect $build"}
  $names=@('registry-guard.deps.json','registry-guard.dll','registry-guard.exe','registry-guard.runtimeconfig.json')
  if(@(Get-ChildItem -LiteralPath $published -Force | Where-Object {$_.PSIsContainer -or $_.Name -notin ($names+'registry-guard.pdb')}).Count){throw 'Unexpected published artifact'}
  $config=Get-Content -LiteralPath (Join-Path $published 'registry-guard.runtimeconfig.json') -Raw | ConvertFrom-Json
  if($config.runtimeOptions.framework.name -ne 'Microsoft.NETCore.App' -or $config.runtimeOptions.framework.version -ne '10.0.15' -or $config.runtimeOptions.rollForward -ne 'Disable'){throw 'Published runtime profile differs'}
  $files=@($names | ForEach-Object {$file=Get-Item -LiteralPath (Join-Path $published $_);[ordered]@{path=$_;bytes=$file.Length;sha256=(Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()}})
  $manifest=[ordered]@{schemaVersion=1;recordType='invocation-guard-manifest';frameworkVersion='10.0.15';runtimeIdentifier='win-x64';files=$files}
  $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $published 'manifest.json')
  $destination=Join-Path $repo 'packages/invocation/native/windows/published'
  if(Test-Path -LiteralPath $destination){
    $directory=Get-Item -LiteralPath $destination
    if(-not $directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'Unsupported generated directory'}
    if(@(Get-ChildItem -LiteralPath $destination -Force | Where-Object {$_.PSIsContainer -or $_.Name -notin ($names+'manifest.json') -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0}).Count){throw 'Unexpected generated occupant'}
  }else{New-Item -ItemType Directory -Path $destination | Out-Null}
  foreach($name in ($names+'manifest.json')){
    Copy-Item -LiteralPath (Join-Path $published $name) -Destination (Join-Path $destination $name) -Force
    if((Get-FileHash -LiteralPath (Join-Path $published $name)).Hash -ne (Get-FileHash -LiteralPath (Join-Path $destination $name)).Hash){throw 'Generated copy differs'}
  }
  $result=@{status='published-and-copied';build=$build;sdkVersion=$SdkVersion;dotnetSha256=$ExpectedDotnetSha256.ToLowerInvariant();destination=$destination;manifestSha256=(Get-FileHash -LiteralPath (Join-Path $destination 'manifest.json')).Hash.ToLowerInvariant()}
  $result | ConvertTo-Json | Tee-Object -FilePath (Join-Path $build 'result.json')
}finally{
  Pop-Location
  foreach($name in ($changed | Sort-Object -Unique)){Remove-Item -LiteralPath ('Env:'+$name) -ErrorAction SilentlyContinue}
  foreach($name in $saved.Keys){Set-Item -LiteralPath ('Env:'+$name) -Value $saved[$name]}
}
