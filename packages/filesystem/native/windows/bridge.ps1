$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false, $true)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false, $true)
Add-Type -Path @((Join-Path $PSScriptRoot 'RootLease.cs'),(Join-Path $PSScriptRoot 'RootLease.Archive.cs'),(Join-Path $PSScriptRoot 'RootLease.Proposals.cs'),(Join-Path $PSScriptRoot 'RootLease.Capture.cs'))
$project = $null
$storage = $null
$route = $null
$routeSnapshot = $null
$initialized = $false
$archiveOnly = $false
$captureOnly = $false
$lastId = 0
$exitCode = 0

function Parse-Object([string]$text) {
    $document = [Text.Json.JsonDocument]::Parse($text)
    try {
        if ($document.RootElement.ValueKind -ne [Text.Json.JsonValueKind]::Object) { throw 'Expected a JSON object.' }
        $result = [Collections.Generic.Dictionary[string,Text.Json.JsonElement]]::new([StringComparer]::Ordinal)
        foreach ($property in $document.RootElement.EnumerateObject()) {
            if (-not $result.TryAdd($property.Name, $property.Value.Clone())) { throw 'Duplicate JSON key.' }
        }
        return ,$result
    } finally { $document.Dispose() }
}
function Keys($request,[string[]]$expected) {
    if ($request.Count -ne $expected.Length) { throw 'Unexpected or missing protocol fields.' }
    foreach ($key in $expected) { if (-not $request.ContainsKey($key)) { throw 'Unexpected or missing protocol fields.' } }
}
function String-Field($request,[string]$name,[int]$limit=4096) {
    if (-not $request.ContainsKey($name) -or $request[$name].ValueKind -ne [Text.Json.JsonValueKind]::String) { throw ('Expected string: '+$name) }
    $value=$request[$name].GetString()
    if ($value.Length -gt $limit) { throw ('Oversized field: '+$name) }
    return $value
}
function Integer-Field($request,[string]$name,[long]$minimum,[long]$maximum) {
    [long]$value=0
    if (-not $request.ContainsKey($name) -or $request[$name].ValueKind -ne [Text.Json.JsonValueKind]::Number -or -not $request[$name].TryGetInt64([ref]$value) -or $value -lt $minimum -or $value -gt $maximum) { throw ('Expected bounded integer: '+$name) }
    return $value
}
function Snapshot($value) {
    if ($null -eq $value) { return $null }
    return [ordered]@{identity=$value.Identity;sha256=$value.Sha256;contentBase64=$value.ContentBase64;securitySha256=$value.SecuritySha256;attributes=$value.Attributes}
}
function Match-Field($value,[string]$field,[string]$pattern,[int]$limit=256) {
    $text=String-Field $value $field $limit
    if ($text -cnotmatch $pattern) { throw ('Invalid removal field: '+$field) }
    return $text
}
function Removal-Anchor([string]$key,[string]$expected) {
    $anchor=$storage.RemovalAnchorRead($key)
    if ($null -eq $anchor) { throw 'Required private removal anchor is missing.' }
    $value=Parse-Object ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($anchor.ContentBase64)))
    Keys $value @('schemaVersion','digest')
    [void](Integer-Field $value 'schemaVersion' 1 1)
    $digest=Match-Field $value 'digest' '\A[a-f0-9]{64}\z' 64
    if ($expected -and $digest -cne $expected) { throw 'Private removal anchor differs from its issued record.' }
    return $digest
}
function Removal-Record([string]$path,[string]$key) {
    $digest=Removal-Anchor $key ''
    $file=$project.Inspect($path)
    if ($null -eq $file -or $file.Sha256 -cne $digest) { throw 'Issued removal record is missing or changed.' }
    return ,(Parse-Object ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($file.ContentBase64))))
}
function Removal-Observation($element) {
    $value=Parse-Object ($element.GetRawText())
    Keys $value @('identity','sha256','securitySha256','attributes')
    return [ordered]@{identity=(Match-Field $value 'identity' '\Awindows:[a-f0-9]{48}\z' 56);sha256=(Match-Field $value 'sha256' '\A[a-f0-9]{64}\z' 64);securitySha256=(Match-Field $value 'securitySha256' '\A[a-f0-9]{64}\z' 64);attributes=[uint](Integer-Field $value 'attributes' 0 ([uint]::MaxValue))}
}
function Removal-Binding($value,[string]$operationId,[int]$version=1) {
    [void](Integer-Field $value 'schemaVersion' $version $version)
    if ((String-Field $value 'operationId' 96) -cne $operationId -or (String-Field $value 'rootIdentity' 128) -cne $project.RootIdentity -or (String-Field $value 'storageRootIdentity' 128) -cne $vault.Identity) { throw 'Removal record belongs to another held workspace.' }
    [void](Removal-Anchor ('fence.'+$operationId) (Match-Field $value 'fenceDigest' '\A[a-f0-9]{64}\z' 64))
    [void](Removal-Anchor ('checkpoint.'+$operationId) (Match-Field $value 'checkpointDigest' '\A[a-f0-9]{64}\z' 64))
}
function Removal-Checkpoint([string]$operationId,[string]$expectedDigest,[string]$fenceDigest) {
    [void](Removal-Anchor ('checkpoint.'+$operationId) $expectedDigest)
    $value=Removal-Record ('.thoth/local/learning-removals/'+$operationId+'/checkpoint.json') ('checkpoint.'+$operationId)
    Keys $value @('schemaVersion','recordType','operationId','binding','fenceDigest','previousCheckpointDigest','coveredAnchors','retiredOperations','snapshotDigest','itemIds')
    [void](Integer-Field $value 'schemaVersion' 1 1)
    if ((String-Field $value 'recordType') -cne 'learning-removal-checkpoint' -or (String-Field $value 'operationId' 96) -cne $operationId -or (Match-Field $value 'fenceDigest' '\A[a-f0-9]{64}\z' 64) -cne $fenceDigest) { throw 'Removal checkpoint identity differs.' }
    $binding=Parse-Object ($value['binding'].GetRawText()); Keys $binding @('projectRoot','rootIdentity','storageRoot','storageRootIdentity','projectId','checkoutId')
    if ((String-Field $binding 'projectRoot') -cne $project.RootPath -or (String-Field $binding 'rootIdentity' 128) -cne $project.RootIdentity -or (String-Field $binding 'storageRoot') -cne $vault.Path -or (String-Field $binding 'storageRootIdentity' 128) -cne $vault.Identity) { throw 'Removal checkpoint belongs to another held workspace.' }
    foreach($name in @('projectId','checkoutId')) { [void](Match-Field $binding $name '\A[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\z' 128) }
    [void](Match-Field $value 'snapshotDigest' '\A[a-f0-9]{64}\z' 64)
    if ($value['previousCheckpointDigest'].ValueKind -ne [Text.Json.JsonValueKind]::Null) { [void](Match-Field $value 'previousCheckpointDigest' '\A[a-f0-9]{64}\z' 64) }
    foreach($name in @('coveredAnchors','retiredOperations','itemIds')) { if($value[$name].ValueKind -ne [Text.Json.JsonValueKind]::Array -or $value[$name].GetArrayLength() -gt 4096) { throw 'Removal checkpoint inventory is not bounded.' } }
    $covered=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach($element in $value['coveredAnchors'].EnumerateArray()) { $entry=Parse-Object ($element.GetRawText()); Keys $entry @('key','digest'); $key=Match-Field $entry 'key' '\A(?:op|intent|result|baseline)\.[a-z0-9][a-z0-9._-]{0,150}\z' 160; if(-not $covered.Add($key)){throw 'Duplicate covered index anchor.'}; [void](Match-Field $entry 'digest' '\A[a-f0-9]{64}\z' 64) }
    $operations=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach($element in $value['retiredOperations'].EnumerateArray()) { if($element.ValueKind -ne [Text.Json.JsonValueKind]::String -or $element.GetString() -cnotmatch '\A[a-f0-9]{64}\z' -or -not $operations.Add($element.GetString())) { throw 'Invalid or duplicate retired index operation.' } }
    $items=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach($element in $value['itemIds'].EnumerateArray()) { if($element.ValueKind -ne [Text.Json.JsonValueKind]::String -or $element.GetString() -cnotmatch '\A[a-f0-9]{64}\z' -or -not $items.Add($element.GetString())) { throw 'Invalid or duplicate checkpoint item.' } }
    return ,$items
}
function Removal-Result($value) {
    $before=$null
    if ($null -ne $value.Before) { $before=[ordered]@{identity=$value.Before.Identity;sha256=$value.Before.Sha256;securitySha256=$value.Before.SecuritySha256;attributes=$value.Before.Attributes} }
    return [ordered]@{path=$value.Path;rootIdentity=$value.RootIdentity;before=$before;dispositionAccepted=$value.DispositionAccepted;after=$value.After.ToString();outcome=$value.Outcome.ToString();observationErrorCode=$value.ObservationErrorCode}
}
function Remove-ReviewedItem([string]$operationId,[string]$itemId) {
    $item=Removal-Record ('.thoth/local/learning-removals/'+$operationId+'/items/'+$itemId+'.json') ('item.'+$operationId+'.'+$itemId)
    $version=Integer-Field $item 'schemaVersion' 1 2
    $locationField=if ($version -eq 1) { 'path' } else { 'target' }
    Keys $item @('schemaVersion','recordType','operationId','itemId','rootIdentity','storageRootIdentity','reviewDigest','fenceDigest','checkpointDigest',$locationField,'expected')
    if ((String-Field $item 'recordType') -cne 'learning-removal-item' -or (String-Field $item 'itemId' 64) -cne $itemId) { throw 'Invalid issued removal item identity.' }
    Removal-Binding $item $operationId $version
    $membership=Removal-Checkpoint $operationId (String-Field $item 'checkpointDigest' 64) (String-Field $item 'fenceDigest' 64)
    if (-not $membership.Contains($itemId)) { throw 'Issued checkpoint does not include this removal item.' }
    [void](Removal-Anchor ('review.'+$operationId) (Match-Field $item 'reviewDigest' '\A[a-f0-9]{64}\z' 64))
    $expected=Removal-Observation $item['expected']
    if ($version -eq 2) {
        $target=Parse-Object ($item['target'].GetRawText())
        $store=String-Field $target 'store' 32
        if ($store -ceq 'core-proposal') {
            Keys $target @('store','operationKey','kind','stageToken')
            $proposal=Match-Field $target 'operationKey' '\A[a-f0-9]{64}\z' 64
            $kind=Match-Field $target 'kind' '\A(?:draft|dossier|manifest)\z' 8
            $stageToken=if ($target['stageToken'].ValueKind -eq [Text.Json.JsonValueKind]::Null) { [NullString]::Value } else { Match-Field $target 'stageToken' '\A[a-f0-9]{64}\z' 64 }
            return Removal-Result ($storage.RemoveProposalExact($proposal,$kind,$stageToken,$expected.identity,$expected.sha256,$expected.securitySha256,$expected.attributes,$project.RootIdentity))
        }
        if ($store -cne 'project') { throw 'Unsupported issued removal target store.' }
        Keys $target @('store','path');$path=String-Field $target 'path'
    } else { $path=String-Field $item 'path' }
    $role='(?:coordinator|architect|designer|developer|builder|qa|documentation|scribe|scrive|historian|researcher|security|gatekeeper|sage)'
    $portable='[a-z0-9][a-z0-9._-]{0,95}'
    $memory='\A\.thoth/memory/(?:lessons/'+$role+'/'+$portable+'\.md|(?:captures|operations)/'+$portable+'\.json|lifecycle/'+$role+'/'+$portable+'\.md|(?:lifecycle-captures|lifecycle-operations)/'+$role+'/'+$portable+'\.json|index-state/(?:'+$role+'|shared)/'+$portable+'\.json)\z'
    $retained='\A\.thoth/local/(?:learning-indexes/'+$portable+'/|transactions/(?:learning-'+$portable+'/|learning-index-'+$portable+'/|lifecycle/'+$role+'/'+$portable+'/))'
    $snapshot='\A\.thoth/local/learning-removals/'+$portable+'/snapshot\.json\z'
    if ($path -cnotmatch $memory -and $path -cnotmatch $retained -and ($path -cnotmatch $snapshot -or $path -ceq ('.thoth/local/learning-removals/'+$operationId+'/snapshot.json'))) { throw 'Removal item escaped supported curated-copy namespaces.' }
    return Removal-Result ($project.RemoveExact($path,$expected.identity,$expected.sha256,$expected.securitySha256,$expected.attributes))
}
function Remove-CompletedMetadata([string]$operationId,[string]$kind,[string]$itemId) {
    $done=Removal-Record ('.thoth/local/learning-removals/'+$operationId+'/complete.json') ('complete.'+$operationId)
    Keys $done @('schemaVersion','recordType','operationId','rootIdentity','storageRootIdentity','fenceDigest','checkpointDigest','cleanup')
    if ((String-Field $done 'recordType') -cne 'learning-removal-completion') { throw 'Invalid removal completion.' }
    Removal-Binding $done $operationId
    $membership=Removal-Checkpoint $operationId (String-Field $done 'checkpointDigest' 64) (String-Field $done 'fenceDigest' 64)
    $cleanup=Parse-Object ($done['cleanup'].GetRawText()); Keys $cleanup @('review','items')
    if ($cleanup['items'].ValueKind -ne [Text.Json.JsonValueKind]::Array -or $cleanup['items'].GetArrayLength() -gt 4096) { throw 'Removal cleanup inventory exceeds its bound.' }
    $selected=$null; $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($element in $cleanup['items'].EnumerateArray()) {
        $entry=Parse-Object ($element.GetRawText()); Keys $entry @('itemId','expected')
        $token=Match-Field $entry 'itemId' '\A[a-f0-9]{64}\z' 64
        if (-not $seen.Add($token) -or -not $membership.Contains($token)) { throw 'Duplicate or unissued cleanup item.' }
        $observed=Removal-Observation $entry['expected']
        if ($kind -ceq 'item' -and $token -ceq $itemId) { $selected=$observed }
    }
    if ($seen.Count -ne $membership.Count) { throw 'Completion cleanup differs from the issued item membership.' }
    $review=$null; if ($cleanup['review'].ValueKind -ne [Text.Json.JsonValueKind]::Null) { $review=Removal-Observation $cleanup['review'] }
    if ($kind -ceq 'review') { $selected=$review; $path='.thoth/local/learning-removals/'+$operationId+'/review.json' }
    else { $path='.thoth/local/learning-removals/'+$operationId+'/items/'+$itemId+'.json' }
    if ($null -eq $selected) { throw 'Completion did not issue this metadata cleanup item.' }
    return Removal-Result ($project.RemoveExact($path,$selected.identity,$selected.sha256,$selected.securitySha256,$selected.attributes))
}
function Respond($id,[bool]$ok,$value) {
    if ($ok) { $response=[ordered]@{id=$id;ok=$true;result=$value} }
    else { $response=[ordered]@{id=$id;ok=$false;error=[string]$value} }
    [Console]::Out.WriteLine(($response | ConvertTo-Json -Compress -Depth 8))
    [Console]::Out.Flush()
}
function Verify-All {
    if ($archiveOnly -or $captureOnly) { $storage.VerifyArchive(); return }
    $project.Verify()
    $storage.VerifyPrivateVault()
    $current=$route.Read()
    if ($current.Identity -cne $routeSnapshot.Identity -or $current.Sha256 -cne $routeSnapshot.Sha256 -or $current.SecuritySha256 -cne $routeSnapshot.SecuritySha256 -or $current.Attributes -ne $routeSnapshot.Attributes) { throw 'Storage routing marker changed.' }
}
function Close-All {
    $failure=$null
    if ($null -ne $storage) { try { $storage.Dispose() } catch { $failure=$_ } }
    if ($null -ne $project) { try { $project.Dispose() } catch { $failure=$_ } }
    if ($null -ne $failure) { throw $failure }
}

try {
    while ($true) {
        $id=$null
        $protocolValid=$false
        $op=$null
        try {
            $line=[Thoth.Native.RootLease]::ReadProtocolLine([Console]::In,1450000)
            if ($null -eq $line) { break }
            $request=Parse-Object $line
            $id=Integer-Field $request 'id' 1 ([int]::MaxValue)
            if ($id -le $lastId) { throw 'Request IDs must increase.' }
            $lastId=$id
            $op=String-Field $request 'op' 32
            switch -CaseSensitive ($op) {
                'captureInit' { Keys $request @('id','op','storageRoot','parentPid','key','owner','createLock') }
                'captureBegin' { Keys $request @('id','op','projectRoot','expectedRootIdentity') }
                'captureReadBegin' { Keys $request @('id','op','parentPid') }
                'captureEnd' { Keys $request @('id','op') }
                'captureBinding' { Keys $request @('id','op') }
                'captureCatalog' { Keys $request @('id','op') }
                'captureRead' { Keys $request @('id','op','name') }
                'captureStage' { Keys $request @('id','op','name','contentBase64') }
                'captureCommit' { Keys $request @('id','op','name','digest','path') }
                'captureLockAvailable' { Keys $request @('id','op','key') }
                'captureClosure' { Keys $request @('id','op','expectedHead','captureId','collector','transport','task','gaps','closedAt','source','loss') }
                'historyInit' { Keys $request @('id','op','storageRoot','parentPid') }
                'historyOpen' { Keys $request @('id','op','initialize') }
                'historyList' { Keys $request @('id','op') }
                'historyRead' { Keys $request @('id','op','name') }
                'historyStage' { Keys $request @('id','op','name','contentBase64') }
                'historyCommit' { Keys $request @('id','op','name','digest','path') }
                'proposalCatalog' { Keys $request @('id','op') }
                'proposalRead' { Keys $request @('id','op','operationKey','kind','stageToken') }
                'proposalRegisterStage' { Keys $request @('id','op','operationKey','contentBase64') }
                'proposalRegisterCommit' { Keys $request @('id','op','operationKey','stageToken','identity','sha256','securitySha256','attributes') }
                'proposalStage' { Keys $request @('id','op','operationKey','kind','contentBase64') }
                'proposalCommit' { Keys $request @('id','op','operationKey','kind','stageToken','identity','sha256','securitySha256','attributes') }
                'init' {
                    if ($request.ContainsKey('creationPolicy')) { Keys $request @('id','op','projectRoot','storageRoot','parentPid','creationPolicy') }
                    else { Keys $request @('id','op','projectRoot','storageRoot','parentPid') }
                }
                'inspect' { Keys $request @('id','op','path') }
                'ensureDirectory' { Keys $request @('id','op','path') }
                'stage' { Keys $request @('id','op','path','contentBase64','metadataTarget') }
                'indexReceiptStage' { Keys $request @('id','op','path','contentBase64','metadataTarget') }
                'removalReceiptStage' { Keys $request @('id','op','path','contentBase64','metadataTarget') }
                'move' { Keys $request @('id','op','source','destination','identity','sha256','securitySha256','attributes') }
                'indexAnchorRead' { Keys $request @('id','op','key') }
                'indexAnchorStage' { Keys $request @('id','op','key','digest') }
                'indexAnchorCommit' { Keys $request @('id','op','key','digest','path') }
                'indexAnchorList' { Keys $request @('id','op') }
                'removalAnchorRead' { Keys $request @('id','op','key') }
                'removalAnchorStage' { Keys $request @('id','op','key','digest') }
                'removalAnchorCommit' { Keys $request @('id','op','key','digest','path') }
                'removalAnchorList' { Keys $request @('id','op') }
                'removalDelete' { Keys $request @('id','op','operationId','itemId') }
                'removalCleanup' { if ($request.ContainsKey('itemId')) { Keys $request @('id','op','operationId','kind','itemId') } else { Keys $request @('id','op','operationId','kind') } }
                'verify' { Keys $request @('id','op') }
                'close' { Keys $request @('id','op') }
                default { throw 'Unsupported operation.' }
            }
            $isInit=$op -ceq 'init' -or $op -ceq 'historyInit' -or $op -ceq 'captureInit'
            if ($isInit -eq $initialized) { throw 'Initialize exactly once before operations.' }
            if ($archiveOnly -and $op -cnotin @('historyRead','historyList','verify','close')) { throw 'Archive retrieval does not permit writes or project operations.' }
            if ($captureOnly -and $op -cnotin @('captureBegin','captureReadBegin','captureEnd','captureBinding','captureCatalog','captureRead','captureStage','captureCommit','captureLockAvailable','captureClosure','verify','close')) { throw 'Capture mode does not permit other workspace operations.' }
            if (-not $captureOnly -and -not $isInit -and $op.StartsWith('capture',[StringComparison]::Ordinal)) { throw 'Capture operations require capture mode.' }
            $protocolValid=$true
            $result=$null
            if ($op -ceq 'captureInit') {
                $storage=[Thoth.Native.RootLease]::new((String-Field $request 'storageRoot'))
                $parentPid=[uint](Integer-Field $request 'parentPid' 1 ([uint]::MaxValue))
                $storage.AttachParentGuard($parentPid)
                $vault=$storage.OpenArchiveVault()
                foreach ($field in @('owner','createLock')) { if ($request[$field].ValueKind -notin @([Text.Json.JsonValueKind]::True,[Text.Json.JsonValueKind]::False)) { throw 'Expected capture boolean.' } }
                $key=String-Field $request 'key' 64
                if ($request['owner'].GetBoolean()) { $storage.OpenCaptureOwner($key,$parentPid,$request['createLock'].GetBoolean()) }
                elseif ($request['createLock'].GetBoolean()) { throw 'Capture retrieval never creates locks.' }
                $captureOnly=$true; $initialized=$true
                Verify-All
                $result=[ordered]@{storageRoot=$storage.RootPath;storageRootIdentity=$storage.RootIdentity;vaultIdentity=$vault.Identity;parentGuard=$true;lockCreated=$storage.CaptureLockCreated}
            } elseif ($op -ceq 'historyInit') {
                $storage=[Thoth.Native.RootLease]::new((String-Field $request 'storageRoot'))
                $storage.AttachParentGuard([uint](Integer-Field $request 'parentPid' 1 ([uint]::MaxValue)))
                $vault=$storage.OpenArchiveVault()
                $storage.AcquireArchiveLock($false)
                if ($null -eq $storage.HistoryRead('history-binding.json')) { throw 'Existing archive binding is missing.' }
                $archiveOnly=$true; $initialized=$true
                Verify-All
                $result=[ordered]@{storageRoot=$storage.RootPath;storageRootIdentity=$storage.RootIdentity;vaultIdentity=$vault.Identity;parentGuard=$true}
            } elseif ($op -ceq 'init') {
                $projectRoot=String-Field $request 'projectRoot'
                $storageRoot=String-Field $request 'storageRoot'
                $parentPid=Integer-Field $request 'parentPid' 1 ([uint]::MaxValue)
                $creationPolicy=if ($request.ContainsKey('creationPolicy')) { String-Field $request 'creationPolicy' 32 } else { 'initialize' }
                if ($creationPolicy -cne 'initialize' -and $creationPolicy -cne 'existing-only') { throw 'Unsupported workspace creation policy.' }
                $allowInitialize=$creationPolicy -ceq 'initialize'
                if ($storageRoot.Equals($projectRoot,[StringComparison]::OrdinalIgnoreCase) -or $storageRoot.StartsWith($projectRoot+'\',[StringComparison]::OrdinalIgnoreCase) -or $projectRoot.StartsWith($storageRoot+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Storage container must be outside and separate from the project tree.' }
                $project=[Thoth.Native.RootLease]::new($projectRoot)
                $project.AcquireCheckoutLock([uint]$parentPid,$allowInitialize)
                $existing=$project.Inspect('.thoth/local/storage.json')
                if (-not $allowInitialize -and $null -eq $existing) { throw 'Existing workspace storage routing marker is missing.' }
                $expectedRoute=$existing
                $storage=[Thoth.Native.RootLease]::new($storageRoot)
                $storage.AttachParentGuard([uint]$parentPid)
                $binding=$null
                if ($null -ne $existing) {
                    $binding=Parse-Object ([Text.UTF8Encoding]::new($false,$true).GetString([Convert]::FromBase64String($existing.ContentBase64)))
                    Keys $binding @('schemaVersion','storagePath','storageRootIdentity')
                    [void](Integer-Field $binding 'schemaVersion' 1 1)
                    if ((String-Field $binding 'storagePath') -cne ($storageRoot+'\vault')) { throw 'Checkout is bound to another storage container.' }
                }
                $vault=$storage.PrivateVault(($allowInitialize -and $null -eq $binding),(-not $allowInitialize))
                if ($null -ne $binding -and (String-Field $binding 'storageRootIdentity') -cne $vault.Identity) { throw 'Recorded vault identity changed.' }
                if ($null -eq $binding) {
                    $marker=[ordered]@{schemaVersion=1;storagePath=$vault.Path;storageRootIdentity=$vault.Identity} | ConvertTo-Json -Compress
                    $expectedRoute=$project.CreateRoutingMarker([Text.UTF8Encoding]::new($false).GetBytes($marker))
                }
                $route=$project.Hold('.thoth/local/storage.json')
                $routeSnapshot=$route.Read()
                if ($routeSnapshot.Identity -cne $expectedRoute.Identity -or $routeSnapshot.Sha256 -cne $expectedRoute.Sha256 -or $routeSnapshot.SecuritySha256 -cne $expectedRoute.SecuritySha256 -or $routeSnapshot.Attributes -ne $expectedRoute.Attributes) { throw 'Storage routing changed during initialization.' }
                $initialized=$true
                Verify-All
                $result=[ordered]@{projectRoot=$project.RootPath;rootIdentity=$project.RootIdentity;storageRoot=$vault.Path;storageRootIdentity=$vault.Identity;vaultCreated=$vault.Created;bridgePid=$PID;parentGuard=$true}
            } elseif ($op -ceq 'close') {
                Close-All
                Respond $id $true $null
                break
            } else {
                Verify-All
                switch -CaseSensitive ($op) {
                    'captureBegin' {
                        $expected=if ($request['expectedRootIdentity'].ValueKind -eq [Text.Json.JsonValueKind]::Null) { $null } else { String-Field $request 'expectedRootIdentity' 256 }
                        $bound=$storage.BeginCaptureBatch((String-Field $request 'projectRoot'),$expected)
                        $result=[ordered]@{projectRoot=$bound.ProjectRoot;rootIdentity=$bound.RootIdentity;storageRoot=$bound.StorageRoot;storageRootIdentity=$bound.StorageRootIdentity;vaultIdentity=$bound.VaultIdentity}
                    }
                    'captureReadBegin' { $storage.BeginCaptureRead([uint](Integer-Field $request 'parentPid' 1 ([uint]::MaxValue))) }
                    'captureEnd' { $storage.EndCaptureBatch() }
                    'captureBinding' { $result=Snapshot ($storage.CaptureBinding()) }
                    'captureCatalog' { $catalog=$storage.CaptureCatalog();$result=[ordered]@{names=@($catalog.Names);stages=@($catalog.Stages);locks=@($catalog.Locks);entries=$catalog.Entries;totalBytes=$catalog.TotalBytes;capacity=$catalog.Capacity} }
                    'captureRead' { $result=Snapshot ($storage.CaptureRead((String-Field $request 'name' 192))) }
                    'captureStage' { $stage=$storage.CaptureStage((String-Field $request 'name' 192),(String-Field $request 'contentBase64' 699052));$result=[ordered]@{path=$stage.Path;snapshot=(Snapshot $stage)} }
                    'captureCommit' { $result=Snapshot ($storage.CaptureCommit((String-Field $request 'name' 192),(String-Field $request 'digest' 64),(String-Field $request 'path' 192))) }
                    'captureLockAvailable' { $result=$storage.CaptureLockAvailable((String-Field $request 'key' 64)) }
                    'captureClosure' {
                        $head=if ($request['expectedHead'].ValueKind -eq [Text.Json.JsonValueKind]::Null) { $null } else { String-Field $request 'expectedHead' 64 }
                        if ($request['gaps'].ValueKind -ne [Text.Json.JsonValueKind]::Array -or $request['gaps'].GetArrayLength() -gt 32) { throw 'Invalid capture gaps.' }
                        [string[]]$gaps=@(foreach ($gap in $request['gaps'].EnumerateArray()) { if ($gap.ValueKind -ne [Text.Json.JsonValueKind]::String) { throw 'Invalid capture gap.' };$gap.GetString() })
                        if ($request['loss'].ValueKind -notin @([Text.Json.JsonValueKind]::True,[Text.Json.JsonValueKind]::False)) { throw 'Invalid capture loss flag.' }
                        $result=Snapshot ($storage.AppendCaptureClosure($head,(String-Field $request 'captureId' 96),(String-Field $request 'collector' 32),(String-Field $request 'transport' 32),(String-Field $request 'task' 32),$gaps,(String-Field $request 'closedAt' 32),(String-Field $request 'source' 16),$request['loss'].GetBoolean()))
                    }
                    'proposalCatalog' {
                        if ($creationPolicy -cne 'existing-only') { throw 'Proposals require an existing workspace.' }
                        $catalog=$storage.ProposalCatalog()
                        $entries=@(foreach ($entry in $catalog.Entries) { [ordered]@{operationKey=$entry.OperationKey;kind=$entry.Kind;stageToken=$entry.StageToken;identity=$entry.Identity;sha256=$entry.Sha256;securitySha256=$entry.SecuritySha256;attributes=$entry.Attributes;bytes=$entry.Bytes} })
                        $result=[ordered]@{entries=$entries;totalBytes=$catalog.TotalBytes;capacity=$catalog.Capacity}
                    }
                    'proposalRead' {
                        if ($creationPolicy -cne 'existing-only') { throw 'Proposals require an existing workspace.' }
                        $token=if ($request['stageToken'].ValueKind -eq [Text.Json.JsonValueKind]::Null) { [NullString]::Value } else { Match-Field $request 'stageToken' '\A[a-f0-9]{64}\z' 64 }
                        $result=Snapshot ($storage.ProposalRead((Match-Field $request 'operationKey' '\A[a-f0-9]{64}\z' 64),(Match-Field $request 'kind' '\A(?:registration|draft|dossier|manifest)\z' 12),$token))
                    }
                    'proposalRegisterStage' {
                        if ($creationPolicy -cne 'existing-only') { throw 'Proposals require an existing workspace.' }
                        $stage=$storage.ProposalRegisterStage((Match-Field $request 'operationKey' '\A[a-f0-9]{64}\z' 64),(String-Field $request 'contentBase64' 180000),$project.RootIdentity)
                        $result=[ordered]@{stageToken=$stage.Path;snapshot=(Snapshot $stage)}
                    }
                    'proposalRegisterCommit' {
                        if ($creationPolicy -cne 'existing-only') { throw 'Proposals require an existing workspace.' }
                        $result=Snapshot ($storage.ProposalCommit((Match-Field $request 'operationKey' '\A[a-f0-9]{64}\z' 64),'registration',(Match-Field $request 'stageToken' '\A[a-f0-9]{64}\z' 64),(String-Field $request 'identity' 128),(String-Field $request 'sha256' 64),(String-Field $request 'securitySha256' 64),[uint](Integer-Field $request 'attributes' 0 ([uint]::MaxValue)),$project.RootIdentity))
                    }
                    'proposalStage' {
                        if ($creationPolicy -cne 'existing-only') { throw 'Proposals require an existing workspace.' }
                        $stage=$storage.ProposalStage((Match-Field $request 'operationKey' '\A[a-f0-9]{64}\z' 64),(Match-Field $request 'kind' '\A(?:draft|dossier|manifest)\z' 8),(String-Field $request 'contentBase64' 710000),$project.RootIdentity)
                        $result=[ordered]@{stageToken=$stage.Path;snapshot=(Snapshot $stage)}
                    }
                    'proposalCommit' {
                        if ($creationPolicy -cne 'existing-only') { throw 'Proposals require an existing workspace.' }
                        $result=Snapshot ($storage.ProposalCommit((Match-Field $request 'operationKey' '\A[a-f0-9]{64}\z' 64),(Match-Field $request 'kind' '\A(?:draft|dossier|manifest)\z' 8),(Match-Field $request 'stageToken' '\A[a-f0-9]{64}\z' 64),(String-Field $request 'identity' 128),(String-Field $request 'sha256' 64),(String-Field $request 'securitySha256' 64),[uint](Integer-Field $request 'attributes' 0 ([uint]::MaxValue)),$project.RootIdentity))
                    }
                    'historyOpen' {
                        if ($request['initialize'].ValueKind -ne [Text.Json.JsonValueKind]::True -and $request['initialize'].ValueKind -ne [Text.Json.JsonValueKind]::False) { throw 'Expected archive initialization boolean.' }
                        $storage.AcquireArchiveLock($request['initialize'].GetBoolean())
                        $result=[ordered]@{storageRoot=$storage.RootPath;storageRootIdentity=$storage.RootIdentity;vaultIdentity=$vault.Identity;parentGuard=$true}
                    }
                    'historyRead' { $result=Snapshot ($storage.HistoryRead((String-Field $request 'name' 128))) }
                    'historyList' { $catalog=$storage.HistoryList();$result=[ordered]@{names=@($catalog.Names);retainedStages=@($catalog.RetainedStages);capacity=$catalog.Capacity} }
                    'historyStage' { $stage=$storage.HistoryStage((String-Field $request 'name' 128),(String-Field $request 'contentBase64' 699052));$result=[ordered]@{path=$stage.Path;snapshot=(Snapshot $stage)} }
                    'historyCommit' { $result=Snapshot ($storage.HistoryCommit((String-Field $request 'name' 128),(String-Field $request 'digest' 64),(String-Field $request 'path' 128))) }
                    'inspect' { $result=Snapshot ($project.Inspect((String-Field $request 'path'))) }
                    'ensureDirectory' {
                        $directory=$project.EnsureDirectory((String-Field $request 'path'))
                        $result=[ordered]@{path=$directory.Path;identity=$directory.Identity;created=$directory.Created}
                    }
                    'stage' { $result=Snapshot ($project.Stage((String-Field $request 'path'),(String-Field $request 'contentBase64' 1398104),(String-Field $request 'metadataTarget'))) }
                    'indexReceiptStage' { $result=Snapshot ($project.IndexReceiptStage((String-Field $request 'path'),(String-Field $request 'contentBase64' 1398104),(String-Field $request 'metadataTarget'))) }
                    'removalReceiptStage' { $result=Snapshot ($project.RemovalReceiptStage((String-Field $request 'path'),(String-Field $request 'contentBase64' 1398104),(String-Field $request 'metadataTarget'))) }
                    'move' { $result=Snapshot ($project.Move((String-Field $request 'source'),(String-Field $request 'destination'),(String-Field $request 'identity' 128),(String-Field $request 'sha256' 64),(String-Field $request 'securitySha256' 64),[uint](Integer-Field $request 'attributes' 0 ([uint]::MaxValue)))) }
                    'verify' { $result=$null }
                    'indexAnchorRead' { $result=Snapshot ($storage.IndexAnchorRead((String-Field $request 'key' 160))) }
                    'indexAnchorStage' { $staged=$storage.IndexAnchorStage((String-Field $request 'key' 160),(String-Field $request 'digest' 64)); $result=[ordered]@{path=$staged.Path;snapshot=(Snapshot $staged)} }
                    'indexAnchorCommit' { $result=Snapshot ($storage.IndexAnchorCommit((String-Field $request 'key' 160),(String-Field $request 'digest' 64),(String-Field $request 'path' 256))) }
                    'indexAnchorList' { $catalog=$storage.IndexAnchorList(); $result=[ordered]@{keys=@($catalog.Keys);retainedStages=@($catalog.RetainedStages);capacity=$catalog.Capacity} }
                    'removalAnchorRead' { $result=Snapshot ($storage.RemovalAnchorRead((String-Field $request 'key' 192))) }
                    'removalAnchorStage' { $staged=$storage.RemovalAnchorStage((String-Field $request 'key' 192),(String-Field $request 'digest' 64)); $result=[ordered]@{path=$staged.Path;snapshot=(Snapshot $staged)} }
                    'removalAnchorCommit' { $result=Snapshot ($storage.RemovalAnchorCommit((String-Field $request 'key' 192),(String-Field $request 'digest' 64),(String-Field $request 'path' 256))) }
                    'removalAnchorList' { $catalog=$storage.RemovalAnchorList(); $result=[ordered]@{keys=@($catalog.Keys);retainedStages=@($catalog.RetainedStages);capacity=$catalog.Capacity} }
                    'removalDelete' { $result=Remove-ReviewedItem (Match-Field $request 'operationId' '\A[a-z0-9][a-z0-9._-]{0,95}\z' 96) (Match-Field $request 'itemId' '\A[a-f0-9]{64}\z' 64) }
                    'removalCleanup' {
                        $operationId=Match-Field $request 'operationId' '\A[a-z0-9][a-z0-9._-]{0,95}\z' 96
                        $kind=Match-Field $request 'kind' '\A(?:review|item)\z' 6; $itemId=''
                        if ($kind -ceq 'item') { $itemId=Match-Field $request 'itemId' '\A[a-f0-9]{64}\z' 64 }
                        elseif ($request.ContainsKey('itemId')) { throw 'Review cleanup does not accept an item token.' }
                        $result=Remove-CompletedMetadata $operationId $kind $itemId
                    }
                }
                Verify-All
            }
            Respond $id $true $result
        } catch {
            $message=$_.Exception.GetBaseException().Message
            if ($message.Length -gt 2048) { $message=$message.Substring(0,2048) }
            Respond $id $false $message
            if (-not $protocolValid -or $op -ceq 'init' -or $op -ceq 'historyInit' -or $op -ceq 'captureInit' -or $op -ceq 'close') { if (-not $protocolValid -or $op -ceq 'close') { $exitCode=1 }; break }
        }
    }
} catch { $exitCode=1 }
finally {
    try { Close-All } catch { [Console]::Error.WriteLine('Native guard cleanup failed; restart the parent process.'); $exitCode=1 }
}
exit $exitCode
