#Requires -Version 7.0
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$scripts = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts'
. (Join-Path $scripts 'dev-paths.ps1')
$base = $ccvRunRoot
$run = Join-Path $base ('hostgate-oracle-fixture-' + [Guid]::NewGuid().ToString('N'))
$nativeDir = Join-Path $run 'native'
$validator = Join-Path $scripts 'hostgate-live-validate.ps1'
Assert-ViewerDevPath $run
[IO.Directory]::CreateDirectory($nativeDir) | Out-Null

function Frame([long]$At, [string]$Window, [string]$Thread, [int]$Generation, [string]$Status = 'bound', [string]$Surface = 'bar') {
    [ordered]@{
        atUnixMs = $At; windowAlias = $Window; evidenceAlias = $Thread
        bindingGeneration = $Generation; status = $Status; surface = $Surface
        visible = $true; hasUsage = $true
        assistantCompletionCount = 3; assistantCompletedAt = $null; assistantLineObservedUnixMs = $null
        liveCheckReply = $false; usageSampledAt = [DateTimeOffset]::FromUnixTimeMilliseconds($At - 100).UtcDateTime.ToString('o')
        visibleContextTokens = 100; visibleContextWindow = 475000
    }
}

function Invalidation([long]$At, [int]$Generation, [string]$Cause) {
    @{ atUnixMs = $At; windowAlias = 'A'; bindingGeneration = $Generation; cause = $Cause }
}

function Require([bool]$Condition, [string]$Failure) {
    if (!$Condition) { throw $Failure }
}

$native = [ordered]@{
    mode = 'follow'
    watchReleased = $true
    supervisor = @{ remainingJobProcesses = 0; webviewAndTemporaryDirectoriesRemoved = $true; exitCode = 0; forced = $false }
    rendered = [Collections.Generic.List[object]]::new()
    invalidations = [Collections.Generic.List[object]]::new()
}
$oracle = [ordered]@{
    version = 1
    method = 'manual-official-deep-link'
    startedAtUnixMs = 1796040300000
    steps = [Collections.Generic.List[object]]::new()
}
$start = [long]$oracle.startedAtUnixMs
$native.rendered.Add((Frame ($start + 20) 'A' 'A' 1))
$native.rendered.Add((Frame ($start + 40) 'B' 'B' 1))
$oracle.initial = @{ A = 'A'; B = 'B'; verifiedAtUnixMs = $start + 100 }
for ($step = 1; $step -le 20; $step++) {
    $at = $start + $step * 1000
    $thread = if ($step % 2) { 'B' } else { 'A' }
    $native.rendered.Add((Frame ($at + 100) 'A' $thread ($step + 1)))
    $native.rendered.Add((Frame ($at + 200) 'B' 'B' 1))
    $native.invalidations.Add((Invalidation ($at + 10) ($step + 1) 'host-content'))
    $oracle.steps.Add(@{ step = $step; A = $thread; B = 'B'; armedAtUnixMs = $at; leftExactAtUnixMs = $at + 90; verifiedAtUnixMs = $at + 300 })
}
$at = $start + 21000
$native.rendered.Add((Frame ($at + 100) 'A' 'B' 22 'pinned' 'panel'))
$native.rendered.Add((Frame ($at + 300) 'A' 'A' 23 'bound' 'panel'))
$native.invalidations.Add((Invalidation ($at + 50) 22 'manual-pin'))
$native.invalidations.Add((Invalidation ($at + 250) 23 'manual-unpin'))
$oracle.pin = @{
    hostA = 'A'; fixedThread = 'B'
    armedAtUnixMs = $at; verifiedAtUnixMs = $at + 150; unpinAtUnixMs = $at + 200; unpinVerifiedAtUnixMs = $at + 350
}
$at = $start + 22000
$reply = Frame ($at + 400) 'A' 'A' 23
$reply.assistantCompletionCount = 4
$reply.assistantCompletedAt = [DateTimeOffset]::FromUnixTimeMilliseconds($at + 100).UtcDateTime.ToString('o')
$reply.assistantLineObservedUnixMs = $at + 150
$reply.visibleContextTokens = 105
$native.rendered.Add($reply)
$oracle.liveReply = @{ A = 'A'; armedAtUnixMs = $at; verifiedAtUnixMs = $at + 500 }
$oracle.finishedAtUnixMs = $at + 600

function Validate-Snapshot {
    $native | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $nativeDir 'result.json') -Encoding utf8NoBOM
    & $validator -RunRoot $run
}

try {
    $oracle | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $run 'oracle.json') -Encoding utf8NoBOM
    $positive = Validate-Snapshot
    Require ($positive.passed -and $positive.switches.completed -eq 20 -and $positive.switches.sameThreadDualWindow -eq 10) 'Positive oracle fixture was rejected.'
    Require ($positive.liveReply.sourceEventToFirstVisibleMs -eq 300 -and $positive.liveReply.observedCompleteLineToFirstVisibleMs -eq 250) 'Reply time attribution is wrong.'

    $stale = Frame ($start + 20 * 1000 + 50) 'A' 'B' 20
    $native.rendered.Add($stale)
    $withStale = Validate-Snapshot
    Require (!$withStale.passed -and $withStale.switches.completed -eq 19 -and $withStale.switches.staleFrames -eq 1) 'A visible stale frame escaped detection.'
    $stale.visible = $false
    Require ((Validate-Snapshot).passed) 'A hidden stale frame corrupted the visible count.'
    $stale.evidenceAlias = $null
    $stale.visible = $true
    Require (!(Validate-Snapshot).passed) 'Visible usage with no recognized thread alias was accepted.'
    $stale.visible = $false
    $native.invalidations[0].cause = 'foreground'
    Require (!(Validate-Snapshot).passed) 'A foreground-only invalidation was accepted.'
    $native.invalidations[0].cause = 'host-content'

    $native.invalidations[20].cause = 'foreground'
    $noPin = Validate-Snapshot
    Require (!$noPin.passed -and $noPin.pin.status -eq 'incomplete') 'A pin without user-action evidence was accepted.'
    $native.invalidations[20].cause = 'manual-pin'

    $oracle.method = 'automated-official-deep-link'
    $oracle | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $run 'oracle.json') -Encoding utf8NoBOM
    Require (!(Validate-Snapshot).pin.hostSwitchWithFixedReading) 'Automated pin lacked cross-switch evidence but claimed it.'
    Require ((Validate-Snapshot).pin.status -ne 'passed') 'Automated pin without a proved host switch was accepted.'

    $oracle.pin.hostBVerifiedAtUnixMs = $oracle.pin.verifiedAtUnixMs + 5
    $oracle.pin.hostARestoredAtUnixMs = $oracle.pin.verifiedAtUnixMs + 20
    $oracle.switchRestored = $true
    $native.rendered.Add((Frame ($oracle.pin.verifiedAtUnixMs + 12) 'A' 'B' 22 'pinned' 'panel'))
    $native.rendered.Add((Frame ($oracle.pin.verifiedAtUnixMs + 25) 'A' 'B' 22 'pinned' 'panel'))
    $oracle.liveReply.sendCount = 1
    $oracle | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $run 'oracle.json') -Encoding utf8NoBOM
    Require ((Validate-Snapshot).liveReply.status -ne 'passed') 'An uncorrelated marked send accepted an arbitrary reply.'
    $reply.liveCheckReply = $true
    $baselineUsage = $reply.usageSampledAt
    $reply.usageSampledAt = [DateTimeOffset]::FromUnixTimeMilliseconds($at - 100).UtcDateTime.ToString('o')
    Require ((Validate-Snapshot).liveReply.status -ne 'passed') 'An unchanged old usage reading passed as a new visible frame.'
    $reply.usageSampledAt = $baselineUsage
    $reply.visibleContextTokens = 100
    Require ((Validate-Snapshot).liveReply.status -ne 'passed') 'An identical bar display was accepted as a new visible reading.'
    $reply.visibleContextTokens = 105
    Require ((Validate-Snapshot).passed) 'Automated oracle with exact fixed scope and one reply was rejected.'

    $wrongAfterPin = Frame ($oracle.pin.verifiedAtUnixMs + 1) 'A' 'A' 21 'bound' 'panel'
    $native.rendered.Add($wrongAfterPin)
    Require ((Validate-Snapshot).pin.status -ne 'passed') 'A wrong alias between initial pin and first host switch escaped detection.'
    $wrongAfterPin.visible = $false
    $oldAfterUnpin = Frame ($oracle.pin.unpinAtUnixMs + 75) 'A' 'B' 22 'pinned' 'panel'
    $native.rendered.Add($oldAfterUnpin)
    Require ((Validate-Snapshot).pin.status -ne 'passed') 'A pinned frame after the unpin signal escaped detection.'
    $oldAfterUnpin.visible = $false

    $native.invalidations.Add((Invalidation ($start + 20120) 22 'host-content'))
    $staleSameAlias = Frame ($start + 20145) 'A' 'A' 21
    $native.rendered.Add($staleSameAlias)
    Require ((Validate-Snapshot).switches.staleFrames -eq 1) 'A stale same-alias frame after a second invalidation escaped detection.'
    $staleSameAlias.visible = $false
    $oracle.steps[19].leftExactAtUnixMs = $start + 20002
    $oldAfterProof = Frame ($start + 20004) 'A' 'B' 20
    $native.rendered.Add($oldAfterProof)
    $oracle | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $run 'oracle.json') -Encoding utf8NoBOM
    Require ((Validate-Snapshot).switches.staleFrames -eq 1) 'An old frame after independent left proof but before invalidation escaped detection.'
    $oldAfterProof.visible = $false

    $reply.assistantCompletionCount = 5
    Require (!(Validate-Snapshot).passed) 'An unrelated completion jump was accepted as this reply.'
    'HostGate fixture passed positive oracle, stale/hidden frames, foreground invalidation, missing pin and unrelated reply.'
}
finally {
    if ((Split-Path -LiteralPath $run) -cne $base -or (Split-Path -Leaf $run) -cnotmatch '^hostgate-oracle-fixture-[0-9a-f]{32}$') {
        throw 'Refusing to clean an unverified directory.'
    }
    foreach ($file in @((Join-Path $nativeDir 'result.json'), (Join-Path $run 'oracle.json'), $nativeDir, $run)) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
}
