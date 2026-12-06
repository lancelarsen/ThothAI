import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hash = value => createHash('sha256').update(value).digest('hex');
const key = value => value.toLowerCase();
const same = (a,b) => key(a) === key(b);
const inside = (parent,child) => same(parent,child) || key(child).startsWith(key(parent)+path.sep);
const check = (condition,message) => { if (!condition) throw new Error(message); };
const encode = script => Buffer.from(script,'utf16le').toString('base64');
const scopeId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

async function ordinary(value,directory=false) {
  check(typeof value === 'string' && path.isAbsolute(value) && !/[\r\n\0"]/u.test(value),
    'Expected an absolute local path for Conversation History scheduling.');
  const normalized = path.resolve(value);
  check(/^[a-z]:\\/iu.test(normalized),'Conversation History scheduling requires a local Windows drive.');
  const stat = await lstat(normalized);
  check(!stat.isSymbolicLink() && (directory ? stat.isDirectory() : stat.isFile()),
    'Expected an ordinary file or directory for Conversation History scheduling.');
  const resolved = await realpath(normalized);
  check(same(normalized,resolved),'Conversation History scheduling does not follow linked paths.');
  return {resolved,stat};
}

/** Prepare a fixed-argv launcher and bind one private bootstrap installation. */
export async function prepareConversationHistoryTask(input) {
  const {configFile,nodeExecutable,collectorScript,projectId,checkoutId,projectRoot,powershellExecutable,storageRoot} = input;
  check(scopeId.test(projectId??'') && scopeId.test(checkoutId??''),'Invalid Conversation History installation identity.');
  const [root,storage,config,node,collector,pwsh,selectedNode,moduleFile] = await Promise.all([
    ordinary(projectRoot,true),ordinary(storageRoot,true),ordinary(configFile),ordinary(nodeExecutable),
    ordinary(collectorScript),ordinary(powershellExecutable),realpath(process.execPath),ordinary(fileURLToPath(import.meta.url)),
  ]);
  for(const target of [storage,config,node,collector,pwsh,moduleFile]) {
    check(!inside(root.resolved,target.resolved),'Conversation History scheduler inputs must be outside the project.');
  }
  check(!inside(storage.resolved,root.resolved) && same(node.resolved,selectedNode),
    'Conversation History scheduling requires the selected external Node runtime and storage.');
  check(same(path.dirname(collector.resolved),path.dirname(moduleFile.resolved))
    && same(path.basename(collector.resolved),'conversation-history.mjs'),
  'Conversation History scheduler requires its adjacent packaged collector.');
  const dependencies=await Promise.all(['conversation-history-store.mjs','conversation-history-source.mjs']
    .map(name=>ordinary(path.join(path.dirname(moduleFile.resolved),name))));
  check(same(path.dirname(config.resolved),path.join(path.dirname(storage.resolved),'bindings'))
    && config.stat.nlink===1 && config.stat.size<=128*1024,
  'Conversation History scheduling requires the private bootstrap binding for this storage.');
  const configBytes = await readFile(config.resolved);
  check(same(path.basename(config.resolved),hash(configBytes)+'.json'),
    'Conversation History bootstrap binding content differs from its issued identity.');
  const bound = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(configBytes));
  check(bound.schemaVersion===1 && bound.projectId===projectId && bound.checkoutId===checkoutId
    && [[bound.projectRoot,root],[bound.storageRoot,storage],[bound.nodeExecutable,node],[bound.powershellExecutable,pwsh]]
      .every(([claim,expected])=>typeof claim==='string' && same(path.resolve(claim),expected.resolved)),
  'Conversation History bootstrap binding does not identify this checkout and runtime.');
  check(bound.nativePrefix?.[0]==='--native-powershell' && typeof bound.nativePrefix?.[1]==='string'
    && same(path.resolve(bound.nativePrefix[1]),pwsh.resolved) && bound.nativePrefix?.[2]==='--native-powershell-sha256'
    && pwsh.stat.size<=128*1024*1024 && bound.nativePrefix?.[3]===hash(await readFile(pwsh.resolved)),
  'Conversation History PowerShell differs from the verified bootstrap runtime.');
  const collectorSources=[collector,...dependencies,moduleFile];
  check(node.stat.size<=128*1024*1024 && collectorSources.every(source=>source.stat.size<=1024*1024),
    'Conversation History schedule inputs exceed the launcher verification bounds.');

  const scope = hash(JSON.stringify([key(root.resolved),key(storage.resolved),projectId,checkoutId])).slice(0,32);
  const checkedFiles=[node,...collectorSources,config];
  const checks=await Promise.all(checkedFiles.map(async file=>{
    const bytes=file===config?configBytes:await readFile(file.resolved);
    check(bytes.length===file.stat.size,'Conversation History schedule input size changed while verifying.');
    return {file:file.resolved,bytes:bytes.length,sha256:hash(bytes)};
  }));
  const data = Buffer.from(JSON.stringify({node:node.resolved,argv:[collector.resolved,'capture',config.resolved],
    checks})).toString('base64');
  // Decode data, then call by argv. No project path is interpolated into PowerShell source.
  const launcher = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; `
    + `$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}')) | ConvertFrom-Json; `
    + `Remove-Item Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue; `
    + `$sha=[Security.Cryptography.SHA256]::Create(); `
    + `try { foreach($inputFile in $d.checks) { $f=[IO.File]::OpenRead($inputFile.file); `
    + `try { if($f.Length -ne $inputFile.bytes -or ([BitConverter]::ToString($sha.ComputeHash($f))).Replace('-','').ToLowerInvariant() -cne $inputFile.sha256) { exit 1 } } `
    + `finally { $f.Dispose() } } } catch { exit 1 } finally { $sha.Dispose() }; `
    + `$arguments=@($d.argv); & $d.node @arguments; exit $LASTEXITCODE`;
  const args = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '+encode(launcher);
  const workingDirectory = path.dirname(collector.resolved);
  const prefix = `Thoth Conversation History v1 ${scope} `;
  return { name:`Thoth Conversation History ${scope}`, prefix, executable:pwsh.resolved, args, workingDirectory,
    description:prefix+hash([pwsh.resolved,args,workingDirectory].join('\n')) };
}

// Verify the installed definition from the Scheduler service before reusing its name.
// TASK_CREATE (2) does not overwrite an occupant; TASK_UPDATE (4) never creates one.
const reconcile = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
function Result([string]$status,[string]$launchStatus='not-requested') {
  [Console]::Out.WriteLine((@{status=$status;launchStatus=$launchStatus} | ConvertTo-Json -Compress))
}
function ActionDigest($action) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($action.Path, $action.Arguments, $action.WorkingDirectory -join [string][char]10))
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
function AccountSid([string]$user) {
  try { return ([Security.Principal.SecurityIdentifier]::new($user)).Value }
  catch { return ([Security.Principal.NTAccount]::new($user)).Translate([Security.Principal.SecurityIdentifier]).Value }
}
function IsOwned($registered, [string]$prefix, [string]$sid) {
  try {
    $d = $registered.Definition
    if ($d.Actions.Count -ne 1 -or $d.Triggers.Count -ne 1) { return $false }
    $a = $d.Actions.Item(1)
    $t = $d.Triggers.Item(1)
    return ($a.Type -eq 0 -and $t.Type -eq 1 -and $t.Enabled -and $t.Repetition.Interval -eq 'PT5M' ` + '`' + String.raw`
      -and [string]::IsNullOrEmpty($t.Repetition.Duration) -and [string]::IsNullOrEmpty($t.EndBoundary) ` + '`' + String.raw`
      -and $d.Principal.RunLevel -eq 0 -and $d.Principal.LogonType -eq 3 -and (AccountSid $d.Principal.UserId) -eq $sid ` + '`' + String.raw`
      -and $d.Settings.MultipleInstances -eq 2 -and $d.Settings.ExecutionTimeLimit -eq 'PT4M' -and $d.Settings.Hidden ` + '`' + String.raw`
      -and $d.RegistrationInfo.Description -ceq ($prefix + (ActionDigest $a)))
  } catch { return $false }
}
try {
  $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
  if ($p.name -cnotmatch '^Thoth Conversation History [a-f0-9]{32}$') { Result 'scheduler-refused'; exit 0 }
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $sid = $identity.User.Value
  $lock = [Threading.Mutex]::new($false, 'LocalThothConversationHistory-'+$p.name.Substring(27))
  $held = $false
  try {
    try { $held = $lock.WaitOne(5000) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) { Result 'scheduler-busy'; exit 0 }
    $service = New-Object -ComObject 'Schedule.Service'
    $service.Connect()
    $folder = $service.GetFolder('')
    $existing = $null
    try { $existing = $folder.GetTask($p.name) } catch {
      if ($_.Exception.HResult -ne -2147024894) { throw }
    }
    $oldDescription = $null
    if ($null -ne $existing) {
      if (-not (IsOwned $existing $p.prefix $sid)) { Result 'scheduler-name-occupied'; exit 0 }
      if (-not $existing.Enabled) { Result 'scheduler-disabled'; exit 0 }
      $oldDescription = $existing.Definition.RegistrationInfo.Description
      if ($oldDescription -ceq $p.description) { Result 'already-scheduled'; exit 0 }
    }
    $d = $service.NewTask(0)
    $d.RegistrationInfo.Description = $p.description
    $d.Principal.UserId = $sid
    $d.Principal.LogonType = 3
    $d.Principal.RunLevel = 0
    $d.Settings.MultipleInstances = 2
    $d.Settings.ExecutionTimeLimit = 'PT4M'
    $d.Settings.StartWhenAvailable = $true
    $d.Settings.DisallowStartIfOnBatteries = $false
    $d.Settings.StopIfGoingOnBatteries = $false
    $d.Settings.Hidden = $true
    $t = $d.Triggers.Create(1)
    $t.StartBoundary = [DateTimeOffset]::Now.AddMinutes(5).ToString('yyyy-MM-ddTHH:mm:sszzz')
    $t.Repetition.Interval = 'PT5M'
    $a = $d.Actions.Create(0)
    $a.Path = $p.executable
    $a.Arguments = $p.args
    $a.WorkingDirectory = $p.workingDirectory
    $flags = if ($null -eq $existing) { 2 } else { 4 }
    $null = $folder.RegisterTaskDefinition($p.name,$d,1,$sid,$null,3,$null)
    if ($null -ne $existing) {
      $checked = $folder.GetTask($p.name)
      if (-not (IsOwned $checked $p.prefix $sid) -or -not $checked.Enabled ` + '`' + String.raw`
          -or $checked.Definition.RegistrationInfo.Description -cne $oldDescription) {
        Result 'scheduler-task-changed'; exit 0
      }
    }
    $task = $folder.RegisterTaskDefinition($p.name,$d,$flags,$sid,$null,3,$null)
    if (-not (IsOwned $task $p.prefix $sid) -or $task.Definition.RegistrationInfo.Description -cne $p.description ` + '`' + String.raw`
        -or -not $task.Enabled) { Result 'scheduler-readback-unverified'; exit 0 }
    $status = if ($flags -eq 2) { 'scheduled' } else { 'schedule-refreshed' }
    $launchStatus = 'requested'
    try { $null = $task.Run($null) } catch { $launchStatus = 'unavailable' }
    Result $status $launchStatus
  } finally {
    if ($held) { $lock.ReleaseMutex() }
    $lock.Dispose()
  }
} catch {
  Result 'scheduler-unavailable'
  exit 0
}`;

const schedulerStatuses=new Set(['scheduled','schedule-refreshed','already-scheduled','scheduler-name-occupied','scheduler-task-changed',
  'scheduler-disabled','scheduler-busy','scheduler-unavailable','scheduler-readback-unverified','scheduler-refused']);

export async function scheduleConversationHistory(input) {
  if(process.platform!=='win32') return {status:'scheduler-unsupported-platform'};
  const task = await prepareConversationHistoryTask(input);
  const output = spawnSync(task.executable,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',encode(reconcile)],{
    input:JSON.stringify(task),encoding:'utf8',cwd:task.workingDirectory,windowsHide:true,maxBuffer:64*1024,timeout:20_000,
  });
  if(output.error||output.status!==0) return {status:'scheduler-result-unconfirmed',taskName:task.name};
  try {
    const response=JSON.parse(output.stdout);
    check(schedulerStatuses.has(response.status)&&['requested','not-requested','unavailable'].includes(response.launchStatus),'Unknown scheduler result.');
    return {status:response.status,taskName:task.name,launchStatus:response.launchStatus};
  } catch { return {status:'scheduler-result-unconfirmed',taskName:task.name}; }
}
