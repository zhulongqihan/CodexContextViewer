#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$RunRoot,
    [ValidateSet('BuildOnly','SelfTest','VerifyActive','Discover','Run','Restore','Step','Send')][string]$Mode = 'Run',
    [ValidatePattern('^0x[0-9A-Fa-f]+$')][string[]]$SyntheticWindows,
    [string[]]$SyntheticReferences,
    [scriptblock]$ConfirmWindow,
    [ValidateSet('A','B')][string]$Target = 'B'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$source = Join-Path $PSScriptRoot 'hostgate-auto-switch.cpp'
$compiler = Join-Path $PSScriptRoot 'hostgate-live-pin-build.cmd'
$runtime = $ccvRunRoot
$run = [IO.Path]::GetFullPath($RunRoot)
if (!$run.StartsWith($runtime + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The switch attempt must be inside the Viewer runtime.'
}
$exe = Join-Path $run 'hostgate-switch.exe'
$resultPath = Join-Path $run 'switch-oracle.json'
foreach ($path in @($source, $compiler, $exe, $resultPath)) {
    for ($component = $path; $component; $component = Split-Path -LiteralPath $component) {
        $item = Get-Item -LiteralPath $component -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'A switch path is a reparse point.' }
    }
}

$desktopMode = $Mode -cnotin 'BuildOnly','SelfTest'
if ($desktopMode -and $env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'The current environment permits Viewer-owned switch fixtures only.' }
if ($desktopMode -and ($SyntheticWindows.Count -ne 2 -or $SyntheticWindows[0] -ieq $SyntheticWindows[1] -or
    $SyntheticReferences.Count -ne 2 -or ($Mode -cne 'VerifyActive' -and !$ConfirmWindow))) {
    throw 'Provide both confirmed synthetic windows and references in A/B order and an independent exact-link confirmer.'
}
$ids = @(foreach ($reference in $SyntheticReferences) {
    $parsed = [guid]::Empty
    if (![guid]::TryParseExact(($reference -creplace '^codex://threads/', ''), 'D', [ref]$parsed) -or $parsed -eq [guid]::Empty) {
        throw 'Invalid synthetic reference.'
    }
    $parsed.ToString('D')
})
if ($desktopMode -and $ids[0] -ceq $ids[1]) { throw 'The synthetic references must be different.' }

[IO.Directory]::CreateDirectory($run) | Out-Null
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
    $toolchain = & $vswhere -latest -products '*' -find 'VC\Auxiliary\Build\vcvars64.bat' | Select-Object -First 1
    if (!$toolchain) { throw 'The native x64 C++ toolchain is required.' }
    $oldTemp = $env:TEMP
    $oldTmp = $env:TMP
    $env:TEMP = $run
    $env:TMP = $run
    Push-Location -LiteralPath $run
    try {
        & $compiler $toolchain $source $exe | Out-Host
        if ($LASTEXITCODE) { throw 'The synthetic switch helper failed to compile.' }
    }
    finally {
        Pop-Location
        $env:TEMP = $oldTemp
        $env:TMP = $oldTmp
    }
}
if ($Mode -ceq 'BuildOnly') { return $exe }

function Call-Native([string]$Operation, [string]$To = 'A', [int]$WindowIndex = 0) {
    $start = [Diagnostics.ProcessStartInfo]::new($exe)
    $start.WorkingDirectory = $run
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.Environment['TEMP'] = $run
    $start.Environment['TMP'] = $run
    $start.ArgumentList.Add($Operation)
    if ($Operation -cne 'self-test') {
        $start.ArgumentList.Add($SyntheticWindows[$WindowIndex].Substring(2))
        $start.ArgumentList.Add($To)
    }
    $child = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $child.StandardOutput.ReadToEndAsync()
        $stderr = $child.StandardError.ReadToEndAsync()
        if ($Operation -cne 'self-test') { foreach ($id in $ids) { $child.StandardInput.WriteLine($id) } }
        $child.StandardInput.Close()
        $timeout = !$child.WaitForExit($(if ($Operation -ceq 'send') { 12000 } else { 3500 }))
        if ($timeout) { $child.Kill(); $child.WaitForExit() }
        $json = $stdout.GetAwaiter().GetResult()
        $null = $stderr.GetAwaiter().GetResult()
        $value = if ($json) { $json | ConvertFrom-Json -AsHashtable } else { @{} }
        $value.exitCode = $child.ExitCode
        $value.timedOut = $timeout
        [pscustomobject]$value
    }
    finally {
        if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }
        $child.Dispose()
    }
}
if ($Mode -ceq 'SelfTest') { return Call-Native 'self-test' }
if ($Mode -ceq 'VerifyActive') {
    return [pscustomobject]@{ A = Call-Native 'verify-active' A 0; B = Call-Native 'verify-active' B 1 }
}

function Unix-Millis { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
function Confirm-Exact([int]$Window, [int]$Session) {
    $verification = @(& $ConfirmWindow $SyntheticWindows[$Window] $ids[$Session])
    $verification.Count -eq 1 -and $verification[0] -is [bool] -and $verification[0]
}

if ($Mode -ceq 'Discover') {
    if (!(Confirm-Exact 0 0) -or !(Confirm-Exact 1 1)) { throw 'Initial synthetic links could not be verified.' }
    return Call-Native 'discover'
}

if ($Mode -ceq 'Send') {
    if (!(Confirm-Exact 1 1) -or !(Confirm-Exact 0 0)) { throw 'Synthetic destination for the single send is unconfirmed.' }
    $receipt = Join-Path $runtime 'evidence/HostGate-live-send-attempt.json'
    foreach ($path in @((Split-Path -Parent $receipt), $receipt)) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Send receipt path is untrusted.' }
    }
    $lock = [IO.File]::Open($receipt, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    try {
        $line = [Text.Encoding]::UTF8.GetBytes('{"scope":"synthetic-A","state":"attempt-started"}')
        $lock.Write($line)
        $lock.Flush($true)
    }
    finally { $lock.Dispose() }
    $sent = Call-Native 'send' 'A'
    $sent | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $run 'send.json') -Encoding utf8NoBOM
    if (!$sent.timedOut -and $sent.exitCode -eq 6 -and $sent.state -ceq 'not-invoked' -and $sent.invoked -eq $false) {
        [IO.File]::Delete($receipt)
    }
    return $sent
}

function Move-Left([int]$Old, [int]$Next, [int]$Ordinal) {
    if (!(Confirm-Exact 0 $Old)) { throw 'Left window does not have the expected approved source chat.' }
    $alias = @('A','B')[$Next]
    $invocation = Call-Native 'switch' $alias
    if (!$invocation.invoked -or !$invocation.invokedAtUnixMs -or $invocation.exitCode) { throw 'The left window lacks a unique accessible exact-ID row.' }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep -Milliseconds 160
        $left = Confirm-Exact 0 $Next
    } while (!$left -and $clock.ElapsedMilliseconds -lt 3600)
    if (!$left) { throw 'The left window did not confirm the approved destination.' }
    $leftConfirmedAt = Unix-Millis
    Start-Sleep -Milliseconds 450
    if (!(Confirm-Exact 1 1)) { throw 'The right window did not confirm synthetic B.' }
    Start-Sleep -Milliseconds 230
    [pscustomobject]@{ step=$Ordinal; armedAtUnixMs=$invocation.invokedAtUnixMs; leftExactAtUnixMs=$leftConfirmedAt;
        verifiedAtUnixMs=(Unix-Millis); A=$alias; B='B'; action='exact-accessible-route' }
}

if ($Mode -ceq 'Step') {
    if (!(Confirm-Exact 1 1)) { throw 'Right window is not the authorized synthetic B chat.' }
    $next = [int]($Target -ceq 'B')
    return Move-Left (1 - $next) $next 1
}
if ($Mode -ceq 'Restore') {
    if ((Confirm-Exact 1 1) -and (Confirm-Exact 0 0)) { return $true }
    if (!(Confirm-Exact 1 1) -or !(Confirm-Exact 0 1)) { return $false }
    $null = Move-Left 1 0 1
    return $true
}

if (Test-Path -LiteralPath $resultPath) { throw 'Use a new directory for each completed switch series.' }
$steps = [Collections.Generic.List[object]]::new()
$summary = [ordered]@{
    version = 1
    method = 'automated-official-deep-link'
    scope = 'two-confirmed-synthetic-windows'
    switchHelperSha256 = (Get-FileHash -LiteralPath $exe).Hash
    startedAtUnixMs = Unix-Millis
    initial = $null
    routePreflight = $null
    steps = $steps
    restored = $false
    stoppedAt = $null
    finishedAtUnixMs = $null
}
$beganScopedActions = $false
try {
    if (!(Confirm-Exact 0 0) -or !(Confirm-Exact 1 1)) { throw 'Initial synthetic links could not be verified.' }
    $initialRoutes = Call-Native 'discover'
    $summary.routePreflight = $initialRoutes
    if (!$initialRoutes.authorized) { throw 'The left window did not expose both exact authorized routes.' }
    $summary.initial = @{ A='A'; B='B'; verifiedAtUnixMs=(Unix-Millis) }
    $beganScopedActions = $true
    for ($step = 1; $step -le 20; $step++) {
        $next = $step % 2
        $steps.Add((Move-Left (1 - $next) $next $step))
    }
    $summary.restored = $true
}
catch {
    $reason = $_.Exception.Message
    $summary.stoppedAt = if ($reason -cin @(
        'Initial synthetic links could not be verified.', 'The left window did not expose both exact authorized routes.',
        'Left window does not have the expected approved source chat.', 'The left window lacks a unique accessible exact-ID row.',
        'The left window did not confirm the approved destination.', 'The right window did not confirm synthetic B.'
    )) { $reason } else { 'The synthetic switch attempt stopped at an internal preflight or tool failure.' }
    if ($beganScopedActions) {
        try {
            if ((Confirm-Exact 1 1) -and (Confirm-Exact 0 0)) { $summary.restored = $true }
            elseif ((Confirm-Exact 1 1) -and (Confirm-Exact 0 1)) {
                $null = Move-Left 1 0 0
                $summary.restored = $true
            }
        }
        catch { $summary.restored = $false }
    }
}
finally {
    $summary.finishedAtUnixMs = Unix-Millis
    $summary | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $resultPath -Encoding utf8NoBOM
}
[pscustomobject]$summary
