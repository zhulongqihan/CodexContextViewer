#Requires -Version 7.0
[CmdletBinding()]
param(
    [string[]]$SyntheticReferences,
    [ValidatePattern('^0x[0-9a-fA-F]+$')][string[]]$SyntheticWindows,
    [switch]$Offline,
    [switch]$InteractiveLive,
    [switch]$AutomaticSwitches,
    [switch]$AutomaticLive,
    [ValidateSet('All', 'Switches', 'PinAndReply')][string]$LivePart = 'All'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$source = $ccvSourceRoot
$runtime = $ccvRunRoot
$base = Join-Path $runtime 'HostGate'
$stamp = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
$attempt = Join-Path $base $stamp.ToString('yyyyMMdd_HHmmssfff')
foreach ($path in @($source, $PSScriptRoot, $runtime, $base, $attempt)) { Assert-ViewerDevPath $path }
if (Test-Path -LiteralPath $attempt) { throw 'HostGate attempt already exists.' }
if ($env:CCV_DISABLE_ROLLOUTS -eq '1' -and ($SyntheticReferences -or $SyntheticWindows -or $InteractiveLive -or $AutomaticSwitches -or $AutomaticLive)) {
    throw 'The current environment permits Viewer-owned HostGate fixtures only.'
}

$ids = @()
if ($SyntheticReferences) {
    if ($SyntheticReferences.Count -ne 2) { throw 'Supply two known synthetic references.' }
    $ids = @(foreach ($reference in $SyntheticReferences) {
        $match = [regex]::Match($reference.Trim(), '^(?:codex://threads/)?([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$')
        if (!$match.Success -or [Guid]::ParseExact($match.Groups[1].Value, 'D') -eq [Guid]::Empty) {
            throw 'An invalid synthetic reference was supplied.'
        }
        $match.Groups[1].Value.ToLowerInvariant()
    })
    if ($ids[0] -ceq $ids[1]) { throw 'Synthetic references must differ.' }
}
if ($SyntheticWindows -and ($SyntheticWindows.Count -ne 2 -or $ids.Count -ne 2 -or $SyntheticWindows[0] -ieq $SyntheticWindows[1])) {
    throw 'A live run needs two separately confirmed synthetic windows and exact references.'
}
if (($InteractiveLive -or $AutomaticSwitches -or $AutomaticLive) -and !$SyntheticWindows) { throw 'Live checks require two confirmed synthetic windows.' }
if (@($InteractiveLive,$AutomaticSwitches,$AutomaticLive | Where-Object {$_}).Count -gt 1) { throw 'Choose one live check.' }

[IO.Directory]::CreateDirectory($attempt) | Out-Null
$progress = [ordered]@{}
$package = Get-AppxPackage -Name OpenAI.Codex | Select-Object Name, Version, Architecture
$summary = [ordered]@{
    asOf = $stamp.ToString('o')
    suite = 'HostGate'
    windowsBuild = [Environment]::OSVersion.Version.Build
    codexPackage = [ordered]@{ name=$package.Name; version=[string]$package.Version; architecture=[string]$package.Architecture }
    shell = 'Tauri 2 / WebView2'
    stages = $progress
}

function Run-Stage {
    param([string]$Name, [scriptblock]$Operation)
    $clock = [Diagnostics.Stopwatch]::StartNew()
    try {
        $output = & $Operation 2>&1 | Out-String
        $status = 'passed'
    }
    catch {
        $output = $_.Exception.Message
        $status = 'failed'
    }
    $log = Join-Path $attempt ($Name+'.log')
    Set-Content -LiteralPath $log -Value $output -Encoding utf8NoBOM
    $progress[$Name] = [ordered]@{ status=$status; elapsedMs=$clock.ElapsedMilliseconds; log=$log }
}

function Invoke-NativeHost {
    param([string]$Mode,[int]$DeadlineMs,[switch]$ForceAfterReady,[string]$AttemptName)
    $resultKey = if ($ForceAfterReady) { 'force' } else { $Mode }
    $dir = Join-Path $attempt $(if ($AttemptName) { $AttemptName } else { $resultKey })
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    $exe = Join-Path $runtime 'm1-target\debug\ccv-host.exe'
    $start = [Diagnostics.ProcessStartInfo]::new($exe)
    $start.WorkingDirectory = $dir
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    foreach ($argument in @("--$Mode", '--run-root', $dir, '--deadline-ms', [string]$DeadlineMs)) {
        $start.ArgumentList.Add($argument)
    }
    if ($ForceAfterReady) { $start.ArgumentList.Add('--force-after-ready') }
    foreach ($name in @('TEMP','TMP')) { $start.Environment[$name] = $dir }
    $start.Environment['CCV_SOURCE_ROOT'] = $source
    $start.Environment['CCV_RUN_ROOT'] = $runtime
    $process = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit($DeadlineMs + 12000)) {
            $process.Kill()
            $process.WaitForExit()
            throw 'The owned native host exceeded its bounded run window.'
        }
        $code = $process.ExitCode
        if ($stderr.GetAwaiter().GetResult().Length -gt 0) { Write-Output 'The owned process emitted diagnostic stderr.' }
        $stdout.GetAwaiter().GetResult()
        $path = Join-Path $dir 'result.json'
        if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw 'Native HostGate did not produce a report.' }
        $summary[$resultKey] = Get-Content -Raw -Encoding utf8 -LiteralPath $path | ConvertFrom-Json -AsHashtable
        if ($code -ne 0) { throw "Owned native host rejected the verification run ($code)." }
        $native = $summary[$resultKey]
        if ($ForceAfterReady) {
            if (!$native.supervisor.forced -or !$native.supervisor.webviewAndTemporaryDirectoriesRemoved -or $native.supervisor.remainingJobProcesses -ne 0) {
                throw 'The forced-release run has incomplete process or directory recovery.'
            }
        } elseif ($Mode -eq 'fixture') {
            if (!$native.watchReleased -or !$native.supervisor.webviewAndTemporaryDirectoriesRemoved -or
                !$native.fixture -or @($native.fixture | Where-Object { !$_.pass }).Count) {
                throw 'The native fixture did not satisfy its measured cases.'
            }
        }
    }
    finally {
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
}

Run-Stage 'sqlite-write-boundary' {
    & python -X utf8 -I -B (Join-Path $source 'collectors\verify_wal.py') $runtime
    if ($LASTEXITCODE) { throw 'SQLite safety fixture returned failure.' }
}
Run-Stage 'collector-fixtures' {
    & (Join-Path $source 'collectors\verify.ps1') -Offline:$Offline
}
if ($ids.Count -eq 2) {
    Run-Stage 'desktop-rollouts' {
        & (Join-Path $source 'collectors\verify.ps1') -Offline:$Offline -SyntheticReferences $ids
    }
} else {
    $progress['desktop-rollouts'] = @{ status='pending'; reason='two-confirmed-synthetic-references-needed' }
}
Run-Stage 'render-ordering' {
    & node (Join-Path $source 'tests\hostgate\render-order.mjs')
    if ($LASTEXITCODE) { throw 'Renderer ordering fixture did not pass.' }
}
Run-Stage 'desktop-oracle-fixtures' {
    & (Join-Path $source 'tests\hostgate\validate-live.ps1')
    $fixture = & (Join-Path $PSScriptRoot 'hostgate-auto-switch.ps1') -RunRoot (Join-Path $attempt 'switch-fixture') -Mode SelfTest
    if (!$fixture.passed -or $fixture.exitCode -ne 0) { throw 'The native desktop switch scope fixture failed.' }
    $fixture | ConvertTo-Json -Depth 4
}
Run-Stage 'sampling-geometry-fixture' {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
    $toolchain = & $vswhere -latest -products '*' -find 'VC\Auxiliary\Build\vcvars64.bat' | Select-Object -First 1
    if (!$toolchain) { throw 'Native x64 C++ build tools are unavailable.' }
    $dir = Join-Path $attempt 'sampling-fixture'
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    $cpp = Join-Path $source 'tests\hostgate\native-sampler-geometry.cpp'
    $exe = Join-Path $dir 'native-sampler-geometry.exe'
    $envBefore = @($env:TEMP,$env:TMP)
    Push-Location -LiteralPath $dir
    try {
        $env:TEMP = $dir
        $env:TMP = $dir
        & (Join-Path $PSScriptRoot 'hostgate-live-pin-build.cmd') $toolchain $cpp $exe
        if ($LASTEXITCODE) { throw 'Native geometry regression did not build.' }
        & $exe
        if ($LASTEXITCODE) { throw 'Native geometry regression failed.' }
    }
    finally { Pop-Location; $env:TEMP = $envBefore[0]; $env:TMP = $envBefore[1] }
}
Run-Stage 'identity-build' { & (Join-Path $source 'identity\build.ps1') }
Run-Stage 'identity-fixtures' {
    & (Join-Path $runtime 'build\ContextViewer.Identity.exe') --self-test
    if ($LASTEXITCODE) { throw 'Identity fixture executable did not pass.' }
}
Run-Stage 'native-build' { & (Join-Path $source 'src-tauri\build.ps1') -Offline:$Offline }
if ($progress['native-build'].status -eq 'passed') {
    Run-Stage 'native-unit' { & (Join-Path $source 'src-tauri\build.ps1') -Offline:$Offline -Test }
    Run-Stage 'native-fixture' {
        try { Invoke-NativeHost -Mode fixture -DeadlineMs 22000 }
        catch {
            $first = $summary.fixture
            $active = @($first.timeline | Where-Object { $_.alias -ceq 'A' -and $_.status -ceq 'visible' }) | Select-Object -First 1
            $interrupted = $active -and @($first.timeline | Where-Object {
                $_.alias -ceq 'A' -and $_.atMs -gt $active.atMs -and $_.status -ceq 'unfocused' -and $_.foregroundScope -ceq 'other'
            }).Count -gt 0
            if (!$interrupted -or !$first.watchReleased -or $first.supervisor.remainingJobProcesses -ne 0 -or
                !$first.supervisor.webviewAndTemporaryDirectoriesRemoved) { throw }
            $summary.fixtureFirstAttempt = [ordered]@{ reason='external-foreground-interruption'; report=(Join-Path $attempt 'fixture/result.json') }
            Invoke-NativeHost -Mode fixture -DeadlineMs 22000 -AttemptName 'fixture-retry'
        }
    }
    Run-Stage 'native-force-release' { Invoke-NativeHost -Mode fixture -DeadlineMs 16000 -ForceAfterReady }
    if ($SyntheticWindows -and $progress['identity-build'].status -eq 'passed') {
        Run-Stage 'desktop-follow' {
            $dir = Join-Path $attempt 'follow'
            $placement = & (Join-Path $source 'src-tauri\test-real-placement.ps1') -SyntheticWindows $SyntheticWindows -ConfirmedSynthetic -RunRoot $dir -SyntheticReferences $ids
            $summary.desktopPlacement = $placement
            $native = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $dir 'result.json') | ConvertFrom-Json -AsHashtable
            $summary.follow = $native
            if ($placement.nativeFollowerExitCode -ne 0 -or !$placement.operations.Restored -or !$placement.operations.BothTargetsSurvived -or !$native.watchReleased -or $native.supervisor.remainingJobProcesses -ne 0) {
                throw 'Desktop placement or release could not be confirmed.'
            }
            $placement | ConvertTo-Json -Depth 6
        }
    } else {
        $progress['desktop-follow'] = @{ status='pending'; reason='live-targets-or-identity-worker-unavailable' }
    }
    if ($InteractiveLive -and $progress['desktop-follow'].status -eq 'passed') {
        Run-Stage 'interactive-live' {
            $live = Join-Path $attempt 'live'
            $summary.live = & (Join-Path $PSScriptRoot 'hostgate-live.ps1') -RunRoot $live -SyntheticReferences $ids -SyntheticWindows $SyntheticWindows -Part $LivePart
            $summary.live | ConvertTo-Json -Depth 12
        }
    }
    if (($AutomaticSwitches -or $AutomaticLive) -and $progress['desktop-follow'].status -eq 'passed') {
        Run-Stage 'automated-desktop' {
            $live = Join-Path $attempt 'live'
            $part = if ($AutomaticLive) { 'All' } else { 'Switches' }
            $summary.live = & (Join-Path $PSScriptRoot 'hostgate-live.ps1') -RunRoot $live -SyntheticReferences $ids -SyntheticWindows $SyntheticWindows -Part $part -Automatic -Minutes 7
            if (($AutomaticLive -and !$summary.live.passed) -or ($AutomaticSwitches -and $summary.live.switches.status -ne 'passed')) {
                throw 'Automated desktop evidence is incomplete. See live/validated.json.'
            }
            $summary.live | ConvertTo-Json -Depth 12
        }
    }
}
$summary.desktopEvidenceScope = if ($SyntheticWindows) { 'two-confirmed-synthetic-windows' } else { 'owned-fixtures-only' }
$follow = $summary.follow
$geometryPassed = $follow.slots.Count -eq 2 -and @($follow.slots | Where-Object {$_.anchorSamples -gt 0 -and $_.maxAnchorErrorDip -le 4}).Count -eq 2
$displayed = @($follow.rendered | Where-Object { $_.visible -and $_.surface -cin 'bar','panel' -and $_.status -eq 'bound' -and $_.hasUsage })
$differentAlias = @($displayed | Where-Object { $_.windowAlias -cne $_.evidenceAlias }).Count
$samples = @($follow.identityProbes | Where-Object received | ForEach-Object {
    if ($null -ne $_.firstSampleMs) { $_.firstSampleMs }
    if ($null -ne $_.secondSampleMs) { $_.secondSampleMs }
} | Sort-Object)
$p95 = if ($samples.Count) { $samples[[Math]::Ceiling($samples.Count * 0.95) - 1] }
$timingPassed = $samples.Count -ge 20 -and $p95 -lt 80
$stationaryBoth = @($displayed | Where-Object {$_.windowAlias -ceq $_.evidenceAlias} | Group-Object windowAlias).Count -eq 2
$summary.binarySha256 = [ordered]@{}
if ($progress['native-build'].status -eq 'passed') {
    $summary.binarySha256.host = (Get-FileHash -LiteralPath (Join-Path $runtime 'm1-target\debug\ccv-host.exe')).Hash
}
if ($progress['identity-build'].status -eq 'passed') {
    $summary.binarySha256.identityWorker = (Get-FileHash -LiteralPath (Join-Path $runtime 'build\ContextViewer.Identity.exe')).Hash
    $summary.binarySha256.identityNative = (Get-FileHash -LiteralPath (Join-Path $runtime 'build\ContextViewer.Identity.Native.dll')).Hash
}
$summary.gates = [ordered]@{
    ownedNative = $progress['native-fixture'].status
    forcedRelease = $progress['native-force-release'].status
    targetedDesktopRollouts = $progress['desktop-rollouts'].status
    desktopGeometrySamples = if($geometryPassed){'passed'}else{'not-proven'}
    renderedDesktopIdentityFrames = $displayed.Count
    differentAliasInPlacementFrames = $differentAlias
    unknownDesktopFrames = @($follow.rendered | Where-Object { $_.status -eq 'unknown' }).Count
    sampleTiming = [ordered]@{ count=$samples.Count; p95Ms=$p95; maxMs=if ($samples.Count) {$samples[-1]}; targetMs=80; passed=$timingPassed }
    stationaryBothWindows = $stationaryBoth
    liveSwitchesAndStaleFrames = if ($summary.live) { $summary.live.switches.status } else { 'requires-independent-desktop-oracle' }
    desktopManualPin = if ($summary.live) { $summary.live.pin.status } else { 'requires-independent-desktop-oracle' }
    desktopLiveReply = if ($summary.live) { $summary.live.liveReply.status } else { 'requires-independent-desktop-oracle' }
    automaticLongTranscriptAndVirtualization = if ($summary.live.passed -and $stationaryBoth -and $timingPassed -and $differentAlias -eq 0) {'passed'} elseif ($SyntheticWindows -and (!$stationaryBoth -or $differentAlias -gt 0)) {'not-passed'} else {'requires-live-oracle'}
}
$summary.status = if (@($progress.Values | Where-Object status -eq 'failed').Count) {'stage-failed'}
    elseif ($summary.live.passed -and $geometryPassed -and $stationaryBoth -and $timingPassed -and $differentAlias -eq 0) {'passed'}
    elseif ($SyntheticWindows) {'live-acceptance-incomplete'} else {'desktop-verification-required'}
$report = Join-Path $attempt 'HostGate.json'
$summary | ConvertTo-Json -Depth 25 | Set-Content -LiteralPath $report -Encoding utf8NoBOM
$report
if ($summary.status -ne 'passed') { throw "HostGate acceptance is incomplete ($($summary.status)). Evidence: $report" }
