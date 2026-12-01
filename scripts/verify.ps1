#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Baseline', 'Spike', 'Spike2', 'HostGate', 'Core', 'Workbench', 'HostIntegration', 'Release')][string]$Suite,
    [switch]$ListWindows,
    [ValidatePattern('^0x[0-9A-Fa-f]+$')][string[]]$SyntheticWindows,
    [string[]]$SyntheticReferences,
    [string[]]$FollowEvidence,
    [string]$SwitchEvidence,
    [switch]$InteractiveLive,
    [switch]$AutomaticSwitches,
    [switch]$AutomaticLive,
    [switch]$KeepRunning,
    [switch]$MetadataOnly,
    [string]$BuildDirectory,
    [ValidateSet('All', 'Switches', 'PinAndReply')][string]$LivePart = 'All'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$sourceRoot = $ccvSourceRoot
$runRoot = $ccvRunRoot
$evidenceRoot = Join-Path $runRoot 'evidence'
Assert-ViewerDevPath $evidenceRoot
if ($MetadataOnly -and ($Suite -ne 'Core' -or !$KeepRunning)) { throw 'MetadataOnly requires Core with KeepRunning.' }

if ($Suite -eq 'Release') {
    if (!$BuildDirectory -or $KeepRunning -or $ListWindows -or $SyntheticWindows -or $SyntheticReferences -or $FollowEvidence -or $SwitchEvidence -or $InteractiveLive -or $AutomaticSwitches -or $AutomaticLive -or $LivePart -ne 'All') {
        throw 'Release requires the sealed BuildDirectory and uses isolated Viewer-owned fixtures.'
    }
    & (Join-Path $PSScriptRoot 'verify-release.ps1') -BuildDirectory $BuildDirectory
    return
}

if ($Suite -in @('Workbench','HostIntegration')) {
    if ($KeepRunning -or $ListWindows -or $SyntheticWindows -or $SyntheticReferences -or $FollowEvidence -or $SwitchEvidence -or $InteractiveLive -or $AutomaticSwitches -or $AutomaticLive) {
        throw 'M3 verification uses Viewer-owned fixtures and no desktop sample handles.'
    }
    & (Join-Path $PSScriptRoot 'verify-m3.ps1') -Suite $Suite -BuildDirectory $BuildDirectory
    return
}
if ($BuildDirectory -and $Suite -ne 'Core') { throw 'BuildDirectory requires Core, Workbench, HostIntegration or Release.' }

if ($Suite -eq 'HostGate') {
    if ($ListWindows -or $FollowEvidence -or $SwitchEvidence) { throw 'Use HostGate synthetic window and reference arguments.' }
    $scope = @{}
    if ($SyntheticReferences) { $scope.SyntheticReferences = $SyntheticReferences }
    if ($SyntheticWindows) { $scope.SyntheticWindows = $SyntheticWindows }
    if ($InteractiveLive) { $scope.InteractiveLive = $true; $scope.LivePart = $LivePart }
    if ($AutomaticSwitches) { $scope.AutomaticSwitches = $true }
    if ($AutomaticLive) { $scope.AutomaticLive = $true }
    & (Join-Path $PSScriptRoot 'verify-hostgate.ps1') @scope
    return
}

if ($Suite -eq 'Core') {
    if ($ListWindows -or $SyntheticWindows -or $SyntheticReferences -or $FollowEvidence -or $SwitchEvidence -or $InteractiveLive -or $AutomaticSwitches -or $AutomaticLive) {
        throw 'Core needs no manual host handles or HostGate options.'
    }
    & (Join-Path $PSScriptRoot 'verify-core.ps1') -KeepRunning:$KeepRunning -BuildDirectory $BuildDirectory -MetadataOnly:$MetadataOnly
    return
}

if ($KeepRunning) { throw 'KeepRunning requires -Suite Core.' }

if ($InteractiveLive -or $AutomaticSwitches -or $AutomaticLive -or $LivePart -ne 'All') { throw 'Live options require -Suite HostGate.' }

if ($Suite -eq 'Spike2') {
    if ($ListWindows -or $FollowEvidence -or $SwitchEvidence) { throw 'Use the Spike-2 reference and window parameters.' }
    if ($SyntheticReferences.Count -ne 2) { throw 'Supply two exact synthetic references.' }
    $scope = @{ SyntheticReferences = $SyntheticReferences }
    if ($SyntheticWindows) { $scope.SyntheticWindows = $SyntheticWindows }
    & (Join-Path $PSScriptRoot 'verify-spike2.ps1') @scope
    return
}

if ($Suite -eq 'Baseline') {
    if ($ListWindows -or $SyntheticWindows -or $SyntheticReferences -or $FollowEvidence -or $SwitchEvidence) { throw 'Window options require -Suite Spike.' }
    & (Join-Path $PSScriptRoot 'verify-baseline.ps1')
    return
}

$probe = Join-Path $sourceRoot 'spike\Probe-WindowIdentity.ps1'
if ($ListWindows) {
    if ($SyntheticWindows -or $SyntheticReferences -or $FollowEvidence -or $SwitchEvidence) { throw 'ListWindows only enumerates window metadata.' }
    & $probe -Mode List
    return
}

$identity = [ordered]@{
    status = 'pending'
    reason = 'two-confirmed-synthetic-windows-and-independent-references-required'
    samples = @()
    desktopSwitchEvidence = $null
}

if ($SwitchEvidence) {
    $switchReport = [IO.Path]::GetFullPath($SwitchEvidence)
    if ($SyntheticWindows.Count -ne 2 -or (Split-Path $switchReport) -ne $evidenceRoot -or
        (Split-Path $switchReport -Leaf) -notmatch '^UIA-Switch-\d{8}_\d{9}\.json$') { throw 'Expected local switch evidence and two confirmed synthetic windows.' }
    if ((Get-Item -LiteralPath $switchReport -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Switch evidence cannot be a reparse point.'
    }
    $sequence = Get-Content -Raw -Encoding utf8 -LiteralPath $switchReport | ConvertFrom-Json
    if ($sequence.Mode -ne 'Switch') { throw 'Expected the dedicated synthetic switch result.' }
    $identity.desktopSwitchEvidence = [ordered]@{
        path = $switchReport
        completed = $sequence.CompletedSwitches
        sameSyntheticThreadBothWindows = $sequence.SameSyntheticThreadBothWindows
        restored = $sequence.RestoredSyntheticMarkers
        technicalIdentities = @($sequence.Steps.LeftIdentity + $sequence.Steps.RightIdentity | Sort-Object -Unique)
        exitCode = $sequence.ExitCode
        temporaryExecutableRemoved = $sequence.TemporaryExecutableRemoved
    }
}
if ($SyntheticWindows -or $SyntheticReferences) {
    if ($SyntheticWindows.Count -ne 2 -or $SyntheticReferences.Count -ne 2) {
        throw 'Supply two confirmed synthetic handles and two A/B desktop references together.'
    }
    $identity.samples = @(& $probe -Mode Probe -WindowHandle $SyntheticWindows -Reference $SyntheticReferences)
    if ($identity.samples.Count -ne 2) { throw 'Expected two synthetic window observations.' }
    $validMarkers = @($identity.samples | Where-Object SyntheticMarker -In 'A', 'B')
    if ($validMarkers.SyntheticMarker -contains 'A' -and $validMarkers.SyntheticMarker -contains 'B') {
        $identified = @($validMarkers | Where-Object { $_.Identity -ceq $_.SyntheticMarker })
        if ($identified.Count -eq 2) {
            $identity.reason = 'two-technical-candidates-matched; desktop-switch-lifecycle-still-required'
        } else {
            $identity.status = 'not-passed'
            $identity.reason = 'automatic-identity-was-not-established-on-both-synthetic-windows'
        }
    } else {
        $identity.status = 'not-passed'
        $identity.reason = 'uia-could-not-confirm-both-synthetic-markers-or-establish-technical-identity'
    }
}

$absent = @(& $probe -Mode Probe -WindowHandle @('0x0', '0x1') -Reference @(
    'codex://threads/11111111-1111-4111-8111-111111111111',
    'codex://threads/22222222-2222-4222-8222-222222222222'
))
if ($absent.Count -ne 2 -or @($absent | Where-Object Identity -ne 'unknown').Count) {
    throw 'An unavailable window must return unknown.'
}

$followSamples = @()
if ($FollowEvidence) {
    if ($FollowEvidence.Count -ne 2 -or $SyntheticWindows.Count -ne 2) {
        throw 'Supply one Follow result per confirmed synthetic window, in the same order.'
    }
    $overlayRoot = Join-Path $runRoot 'Overlay'
    $followSamples = @(foreach ($file in $FollowEvidence) {
        $fullPath = [IO.Path]::GetFullPath($file)
        $attempt = Split-Path $fullPath
        if ((Split-Path $attempt) -ne $overlayRoot -or (Split-Path $attempt -Leaf) -notlike '*-follow' -or
            (Split-Path $fullPath -Leaf) -ne 'result.json') { throw 'Expected Viewer Follow evidence.' }
        foreach ($part in @($overlayRoot, $attempt, $fullPath)) {
            if ((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw 'Follow evidence cannot be a reparse point.'
            }
        }
        $sample = Get-Content -Raw -Encoding utf8 -LiteralPath $fullPath | ConvertFrom-Json
        if ($sample.mode -ne 'Follow' -or 'targetScope=confirmed-synthetic-store-window' -notin $sample.observations) {
            throw 'Expected an observation of a confirmed synthetic Codex window.'
        }
        $sample | Select-Object status, package, exitCode, buildRemoved, observations, reportPath
    })
}

$package = Get-AppxPackage -Name OpenAI.Codex | Select-Object Name, Architecture, Version, PackageFamilyName
if (!$package) { throw 'The target OpenAI.Codex package is missing.' }
$hostWindows = @(& $probe -Mode List | Select-Object Left, Top, Right, Bottom, DPI, State)
$routeA = & (Join-Path $sourceRoot 'spike\Probe-Data.ps1')
$overlay = Join-Path $sourceRoot 'spike\Overlay.ps1'
$overlayFixture = & $overlay -Mode Fixture -RunRoot $runRoot
$fixture = & (Join-Path $sourceRoot 'spike\Test-EventIsolation.ps1')

$stamp = [TimeZoneInfo]::ConvertTime([DateTimeOffset]::UtcNow, [TimeZoneInfo]::FindSystemTimeZoneById('China Standard Time'))
$result = [ordered]@{
    suite = 'Spike'
    sampledAt = $stamp.ToString('o')
    status = 'evidence-captured; desktop gate incomplete'
    host = [ordered]@{ build = [Environment]::OSVersion.Version.Build; name = $package.Name; architecture = [string]$package.Architecture; version = [string]$package.Version }
    hostWindowFrames = $hostWindows
    routeA = $routeA
    desktopIdentity = $identity
    unavailableWindowReturnsUnknown = $true
    overlayFixture = $overlayFixture | Select-Object status, exitCode, buildRemoved, observations, reportPath
    desktopOverlayLifecycle = $followSamples
    eventFixture = $fixture
    routeSelected = $false
}
$report = Join-Path $evidenceRoot ('Spike-' + $stamp.ToString('yyyyMMdd_HHmmssfff') + '.json')
$content = $result | ConvertTo-Json -Depth 15
$stream = [IO.File]::Open($report, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
    $writer = [IO.StreamWriter]::new($stream, [Text.UTF8Encoding]::new($false))
    try { $writer.WriteLine($content) } finally { $writer.Dispose() }
} finally { $stream.Dispose() }
$report
