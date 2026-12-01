#Requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$RunRoot)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$runs = $ccvRunRoot
$run = [IO.Path]::GetFullPath($RunRoot)
if (!$run.StartsWith($runs + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'HostGate live evidence must remain inside the Viewer runtime.'
}
$oraclePath = Join-Path $run 'oracle.json'
$nativePath = Join-Path $run 'native/result.json'
foreach ($path in @($oraclePath, $nativePath)) {
    for ($part = $path; $part; $part = Split-Path -LiteralPath $part) {
        $item = Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'HostGate live evidence rejects reparse points.'
        }
    }
}

function Read-Record([string]$Path) {
    $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
    if (!$item) { return $null }
    if ($item.PSIsContainer -or $item.Length -gt 32MB) { throw 'Invalid HostGate live record.' }
    Get-Content -Raw -LiteralPath $Path -Encoding utf8 | ConvertFrom-Json -AsHashtable
}

function FirstFrame($Candidates, [long]$From, [long]$Through, [string]$Window, [string]$Thread, [string]$Kind) {
    $Candidates | Where-Object {
        $_.atUnixMs -ge $From -and $_.atUnixMs -le $Through -and
        $_.windowAlias -ceq $Window -and $_.evidenceAlias -ceq $Thread -and $_.status -ceq $Kind
    } | Select-Object -First 1
}

function Source-Millis($Value) {
    if ($Value -is [DateTimeOffset]) { return $Value.ToUnixTimeMilliseconds() }
    if ($Value -is [DateTime]) { return ([DateTimeOffset]$Value).ToUnixTimeMilliseconds() }
    $time = [DateTimeOffset]::MinValue
    if ($Value -is [string] -and [DateTimeOffset]::TryParse(
        $Value, [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$time
    )) { return $time.ToUnixTimeMilliseconds() }
    0
}

$oracle = Read-Record $oraclePath
$native = Read-Record $nativePath
$summary = [ordered]@{
    scope = 'two-confirmed-synthetic-windows'
    oracle = if ($oracle) { [string]$oracle.method } else { 'missing' }
    switches = [ordered]@{ status = 'incomplete'; completed = 0; sameThreadDualWindow = 0; staleFrames = $null; cases = @() }
    pin = [ordered]@{ status = 'incomplete' }
    liveReply = [ordered]@{ status = 'incomplete' }
    released = $false
    passed = $false
}
if (!$oracle -or !$native) { [pscustomobject]$summary; return }
if ($oracle.version -ne 1 -or $oracle.method -cnotin 'manual-official-deep-link','automated-official-deep-link' -or
    $native.mode -cne 'follow' -or !$oracle.startedAtUnixMs -or !$oracle.finishedAtUnixMs -or
    $oracle.startedAtUnixMs -ge $oracle.finishedAtUnixMs) {
    throw 'The independent oracle record is unrecognized.'
}
$summary.binarySha256 = $oracle.binarySha256
$summary.part = $oracle.part
$automated = $oracle.method -ceq 'automated-official-deep-link'

$summary.released = $native.watchReleased -eq $true -and $native.supervisor.remainingJobProcesses -eq 0 -and
    $native.supervisor.webviewAndTemporaryDirectoriesRemoved -eq $true -and
    $native.supervisor.exitCode -eq 0 -and $native.supervisor.forced -eq $false
$base = [long]$oracle.startedAtUnixMs
$end = [long]$oracle.finishedAtUnixMs
$frames = @($native.rendered | Where-Object {
    $_.visible -eq $true -and $_.atUnixMs -ge $base -and $_.atUnixMs -le $end -and
    $_.windowAlias -cin 'A', 'B' -and $_.surface -cin 'bar', 'panel' -and
    $_.hasUsage -eq $true
} | Sort-Object atUnixMs)
$invalidations = @($native.invalidations | Where-Object {
    $_.windowAlias -cin 'A', 'B' -and $_.atUnixMs -ge $base -and $_.atUnixMs -le $end -and $_.bindingGeneration -gt 0
} | Sort-Object atUnixMs, bindingGeneration)

$samples = [Collections.Generic.List[object]]::new()
$stale = 0
$previous = [long]$oracle.initial.verifiedAtUnixMs
$initialA = FirstFrame $frames $base $previous 'A' 'A' 'bound'
$initialB = FirstFrame $frames $base $previous 'B' 'B' 'bound'
$initial = $oracle.initial.A -ceq 'A' -and $oracle.initial.B -ceq 'B' -and $initialA -and $initialB
if ($initial) {
    foreach ($step in $oracle.steps) {
        if ($samples.Count -ge 20) { throw 'Unexpected switch count.' }
        $ordinal = $samples.Count + 1
        $target = if ($ordinal % 2) { 'B' } else { 'A' }
        $armed = [long]$step.armedAtUnixMs
        $verified = [long]$step.verifiedAtUnixMs
        $exactLeft = [long]$step.leftExactAtUnixMs
        if ($step.step -ne $ordinal -or $step.A -cne $target -or $step.B -cne 'B' -or
            $armed -lt $previous -or $verified -le $armed -or $verified -gt $end -or
            ($automated -and ($exactLeft -lt $armed -or $exactLeft -gt $verified))) {
            throw 'The independent switch sequence is invalid.'
        }

        $invalidation = $invalidations | Where-Object {
            $_.windowAlias -ceq 'A' -and $_.cause -ceq 'host-content' -and
            $_.atUnixMs -ge $armed -and $_.atUnixMs -le $verified
        } | Select-Object -First 1
        $candidate = if ($invalidation) {
            FirstFrame @($frames | Where-Object bindingGeneration -GE $invalidation.bindingGeneration) $invalidation.atUnixMs $verified 'A' $target 'bound'
        }
        $right = FirstFrame $frames $armed $verified 'B' 'B' 'bound'
        $leftChanges = @($invalidations | Where-Object { $_.windowAlias -ceq 'A' -and $_.atUnixMs -le $verified })
        $leftBoundary = if ($invalidation -and $automated) { [Math]::Min([long]$invalidation.atUnixMs, $exactLeft) }
            elseif ($invalidation) { $invalidation.atUnixMs }
            elseif ($automated) { $exactLeft }
        $leftStale = @($frames | Where-Object {
            if (!$leftBoundary -or $_.windowAlias -cne 'A' -or $_.atUnixMs -lt $leftBoundary -or $_.atUnixMs -gt $verified) { return $false }
            $frame = $_
            $latest = $leftChanges | Where-Object { $_.atUnixMs -le $frame.atUnixMs } | Select-Object -Last 1
            $frame.evidenceAlias -cne $target -or $frame.status -cne 'bound' -or
                ($latest -and $frame.bindingGeneration -lt $latest.bindingGeneration)
        }).Count
        $rightWrong = @($frames | Where-Object {
            if ($_.windowAlias -cne 'B' -or $_.atUnixMs -lt $armed -or $_.atUnixMs -gt $verified) { return $false }
            $frame = $_
            $lastRightSignal = $invalidations | Where-Object {
                $_.windowAlias -ceq 'B' -and $_.atUnixMs -le $frame.atUnixMs
            } | Select-Object -Last 1
            $frame.evidenceAlias -cne 'B' -or $frame.status -cne 'bound' -or
                ($lastRightSignal -and $frame.bindingGeneration -lt $lastRightSignal.bindingGeneration)
        }).Count
        $stale += $leftStale + $rightWrong
        $passed = [bool]($candidate -and $right -and $invalidation -and ($leftStale + $rightWrong) -eq 0)
        $samples.Add([pscustomobject]@{
            step = $ordinal
            left = $target
            right = 'B'
            positiveLeft = [bool]$candidate
            positiveRight = [bool]$right
            generationAdvanced = [bool]$invalidation
            sameThread = $target -ceq 'B'
            staleFramesFromInvalidation = $leftStale + $rightWrong
            invalidationToFirstVisibleMs = if ($invalidation) { $candidate.atUnixMs - $invalidation.atUnixMs }
            passed = $passed
        })
        $previous = $verified
    }
}
$summary.switches.cases = $samples.ToArray()
$summary.switches.completed = @($samples | Where-Object passed).Count
$summary.switches.sameThreadDualWindow = @($samples | Where-Object { $_.passed -and $_.sameThread }).Count
if ($initial -and $invalidations.Count) { $summary.switches.staleFrames = $stale }
$durations = @($samples | Where-Object passed | ForEach-Object invalidationToFirstVisibleMs | Sort-Object)
$summary.switches.invalidationToFirstVisibleP95Ms = if ($durations.Count) { $durations[[int][Math]::Ceiling(0.95 * $durations.Count) - 1] }
$summary.switches.status = if ($summary.switches.completed -eq 20 -and $summary.switches.sameThreadDualWindow -eq 10 -and
    $stale -eq 0 -and $summary.switches.invalidationToFirstVisibleP95Ms -le 500) {
    'passed'
} else {
    'incomplete'
}

$pin = $oracle.pin
if ($pin -and $pin.hostA -ceq 'A' -and $pin.fixedThread -ceq 'B' -and $pin.armedAtUnixMs -ge $previous -and
    $pin.armedAtUnixMs -lt $pin.verifiedAtUnixMs -and $pin.verifiedAtUnixMs -le $pin.unpinAtUnixMs -and
    $pin.unpinAtUnixMs -lt $pin.unpinVerifiedAtUnixMs -and $pin.unpinVerifiedAtUnixMs -le $end) {
    $panelFrames = @($frames | Where-Object surface -CEQ 'panel')
    $fixed = FirstFrame $panelFrames $pin.armedAtUnixMs $pin.verifiedAtUnixMs 'A' 'B' 'pinned'
    $restored = FirstFrame $frames $pin.unpinAtUnixMs $pin.unpinVerifiedAtUnixMs 'A' 'A' 'bound'
    $fixedSignal = $invalidations | Where-Object {
        $fixed -and $_.windowAlias -ceq 'A' -and $_.cause -ceq 'manual-pin' -and
        $_.atUnixMs -ge $pin.armedAtUnixMs -and $_.atUnixMs -le $fixed.atUnixMs -and
        $_.bindingGeneration -le $fixed.bindingGeneration
    } | Select-Object -First 1
    $restoredSignal = $invalidations | Where-Object {
        $restored -and $_.windowAlias -ceq 'A' -and $_.cause -ceq 'manual-unpin' -and
        $_.atUnixMs -ge $pin.unpinAtUnixMs -and $_.atUnixMs -le $restored.atUnixMs -and
        $_.bindingGeneration -le $restored.bindingGeneration
    } | Select-Object -First 1
    $otherWrong = @($frames | Where-Object {
        $_.windowAlias -ceq 'B' -and $_.atUnixMs -ge $pin.armedAtUnixMs -and
        $_.atUnixMs -le $pin.unpinVerifiedAtUnixMs -and ($_.status -cne 'bound' -or $_.evidenceAlias -cne 'B')
    }).Count
    $wrongWhileFixed = @($frames | Where-Object {
        $fixedSignal -and $_.windowAlias -ceq 'A' -and $_.atUnixMs -ge $fixedSignal.atUnixMs -and
        $_.atUnixMs -lt $pin.unpinAtUnixMs -and ($_.status -cne 'pinned' -or $_.evidenceAlias -cne 'B' -or
            $_.bindingGeneration -lt $fixedSignal.bindingGeneration)
    }).Count
    $wrongAfterClear = @($frames | Where-Object {
        $restoredSignal -and $_.windowAlias -ceq 'A' -and $_.atUnixMs -ge $restoredSignal.atUnixMs -and
        $_.atUnixMs -le $pin.unpinVerifiedAtUnixMs -and ($_.status -cne 'bound' -or $_.evidenceAlias -cne 'A' -or
            $_.bindingGeneration -lt $restoredSignal.bindingGeneration)
    }).Count
    $heldAcrossSwitch = $false
    if ($automated -and $pin.hostBVerifiedAtUnixMs -ge $pin.verifiedAtUnixMs -and
        $pin.hostARestoredAtUnixMs -gt $pin.hostBVerifiedAtUnixMs -and $pin.hostARestoredAtUnixMs -lt $pin.unpinAtUnixMs) {
        $heldOnB = FirstFrame $panelFrames $pin.hostBVerifiedAtUnixMs $pin.hostARestoredAtUnixMs 'A' 'B' 'pinned'
        $heldOnA = FirstFrame $panelFrames $pin.hostARestoredAtUnixMs $pin.unpinAtUnixMs 'A' 'B' 'pinned'
        $heldAcrossSwitch = [bool]($heldOnB -and $heldOnA)
    }
    $summary.pin = [ordered]@{
        status = if ($fixedSignal -and $restoredSignal -and !$otherWrong -and !$wrongWhileFixed -and !$wrongAfterClear -and
            (!$automated -or $heldAcrossSwitch)) { 'passed' } else { 'incomplete' }
        visiblePanelFixed = [bool]$fixed
        visibleAutomaticRestored = [bool]$restored
        deliberatePinAction = [bool]$fixedSignal
        deliberateUnpinAction = [bool]$restoredSignal
        unrelatedPinnedFrames = $otherWrong
        wrongWhileFixed = $wrongWhileFixed
        wrongAfterClear = $wrongAfterClear
        hostSwitchWithFixedReading = $heldAcrossSwitch
    }
}

$live = $oracle.liveReply
if ($live -and (!$automated -or $live.sendCount -eq 1) -and $live.A -ceq 'A' -and $live.armedAtUnixMs -ge $pin.unpinVerifiedAtUnixMs -and
    $live.armedAtUnixMs -lt $live.verifiedAtUnixMs -and $live.verifiedAtUnixMs -le $end) {
    $baseline = $frames | Where-Object {
        $_.windowAlias -ceq 'A' -and $_.evidenceAlias -ceq 'A' -and $_.status -ceq 'bound' -and
        $_.atUnixMs -lt $live.armedAtUnixMs -and $null -ne $_.assistantCompletionCount -and
        (!$automated -or ((Source-Millis $_.usageSampledAt) -gt 0 -and $null -ne $_.visibleContextTokens))
    } | Select-Object -Last 1
    $newFrame = $frames | Where-Object {
        $baseline -and $_.windowAlias -ceq 'A' -and $_.evidenceAlias -ceq 'A' -and $_.status -ceq 'bound' -and
        $_.atUnixMs -ge $live.armedAtUnixMs -and $_.atUnixMs -le $live.verifiedAtUnixMs -and
        $_.assistantCompletionCount -gt $baseline.assistantCompletionCount -and
        $_.assistantLineObservedUnixMs -ge $live.armedAtUnixMs -and
        (!$automated -or ($_.liveCheckReply -eq $true -and (Source-Millis $_.usageSampledAt) -ge $live.armedAtUnixMs -and
            (Source-Millis $_.usageSampledAt) -gt (Source-Millis $baseline.usageSampledAt) -and
            ($_.surface -ceq 'panel' -or ($null -ne $_.visibleContextTokens -and
                ($_.visibleContextTokens -ne $baseline.visibleContextTokens -or $_.visibleContextWindow -ne $baseline.visibleContextWindow)))))
    } | Select-Object -First 1
    $sourceMillis = Source-Millis $newFrame.assistantCompletedAt
    $read = [long]$newFrame.assistantLineObservedUnixMs
    $shown = [long]$newFrame.atUnixMs
    $consistent = $sourceMillis -ge $live.armedAtUnixMs -and $read -ge $sourceMillis -and
        $shown -ge $read -and $newFrame.assistantCompletionCount -eq $baseline.assistantCompletionCount + 1
    $summary.liveReply = [ordered]@{
        status = if ($consistent -and ($shown - $sourceMillis) -le 1000) { 'passed' } else { 'incomplete' }
        positiveSamples = if ($consistent) { 1 } else { 0 }
        sourceEventToFirstVisibleMs = if ($consistent) { $shown - $sourceMillis }
        observedCompleteLineToFirstVisibleMs = if ($consistent) { $shown - $read }
        clock = 'rollout source UTC, collector complete-line observation UTC, Viewer visible frame UTC'
    }
}

$summary.passed = $summary.released -and $summary.switches.status -eq 'passed' -and
    $summary.pin.status -eq 'passed' -and $summary.liveReply.status -eq 'passed' -and
    !$native.renderEventsDropped -and !$native.invalidationsDropped -and (!$automated -or $oracle.switchRestored -eq $true)
[pscustomobject]$summary
