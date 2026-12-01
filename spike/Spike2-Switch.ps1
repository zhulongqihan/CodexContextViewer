[CmdletBinding()]
param(
    [ValidateSet('Discover', 'Switch', 'Restore', 'NegativeControls')][string]$Mode = 'Discover',
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9A-Fa-f]+$')][string]$LeftWindow,
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9A-Fa-f]+$')][string]$RightWindow,
    [Parameter(Mandatory)][string]$IndexJson
)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
if ($env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'Live chat switching is disabled for this environment.' }
$run = $ccvRunRoot
$tmp = Join-Path $run 'tmp'
$evidence = Join-Path $run 'evidence'
$at = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
$stamp = $at.ToString('yyyyMMdd_HHmmssfff')
$exe = Join-Path $tmp "Spike2-Switch-$stamp.exe"
$report = Join-Path $evidence "Spike2-Switch-$stamp.json"
$sources = @('Probe-WindowIdentity.cs', 'Probe-TwentySwitches.cs', 'Spike2-Identity.cs', 'Spike2-Switch.cs') |
    ForEach-Object { Join-Path $PSScriptRoot $_ }
foreach ($path in (@($tmp, $evidence, $exe, $report) + $sources)) { Assert-ViewerDevPath $path }
foreach ($directory in @($tmp, $evidence)) { [IO.Directory]::CreateDirectory($directory) | Out-Null }
if ((Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $report)) { throw 'Attempt output already exists.' }

# Keep the authorization index inside this PowerShell session and the child's stdin.
try { $records = @(ConvertFrom-Json -InputObject $IndexJson -AsHashtable) }
catch { throw 'The two-record index could not be parsed.' }
if ($records.Count -ne 2) { throw 'The index must contain exactly two records.' }
$threadIds = [Collections.Generic.HashSet[guid]]::new()
$authorized = foreach ($alias in @('A', 'B')) {
    $record = @($records | Where-Object { $_.alias -ceq $alias })
    if ($record.Count -ne 1) { throw 'An expected synthetic alias is missing or ambiguous.' }
    $id = [guid]::Empty
    if (![guid]::TryParseExact($record[0].threadId, 'D', [ref]$id) -or $id -eq [guid]::Empty -or !$threadIds.Add($id)) {
        throw 'The index does not contain distinct authorized thread identities.'
    }
    if (@('userText', 'assistantText').Where({ $record[0][$_] -isnot [string] -or [string]::IsNullOrWhiteSpace($record[0][$_]) }).Count) {
        throw 'An authorized message body is missing.'
    }
    @{ id = $id.ToString('D'); userText = $record[0].userText; assistantText = $record[0].assistantText }
}

function ConvertTo-IndexLines($pairs) {
    foreach ($entry in $pairs) {
        $entry.id
        [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($entry.userText))
        [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($entry.assistantText))
    }
}

$stdin = @(ConvertTo-IndexLines $authorized)
if ($Mode -eq 'NegativeControls') {
    $missing = @($authorized | ForEach-Object { @{ id = $_.id; userText = 'CCV-NEGATIVE-MISSING-REQUEST'; assistantText = 'CCV-NEGATIVE-MISSING-REPLY' } })
    $shared = @($authorized | ForEach-Object { @{ id = $_.id; userText = $authorized[0].userText; assistantText = $authorized[0].assistantText } })
    $stdin += @(ConvertTo-IndexLines $missing)
    $stdin += @(ConvertTo-IndexLines $shared)
}

function Invoke-SwitchProbe {
    param([string]$Operation, [int]$DeadlineMs)

    $start = [Diagnostics.ProcessStartInfo]::new($exe)
    foreach ($argument in @($Operation.ToLowerInvariant(), $LeftWindow.Substring(2), $RightWindow.Substring(2))) {
        $start.ArgumentList.Add($argument)
    }
    $start.WorkingDirectory = $run
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.Environment['TEMP'] = $tmp
    $start.Environment['TMP'] = $tmp
    $proc = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $proc.StandardOutput.ReadToEndAsync()
        $stderr = $proc.StandardError.ReadToEndAsync()
        foreach ($line in $stdin) { $proc.StandardInput.WriteLine($line) }
        $proc.StandardInput.Close()
        $timedOut = !$proc.WaitForExit($DeadlineMs)
        if ($timedOut) { $proc.Kill(); $proc.WaitForExit() }
        [pscustomobject]@{
            ExitCode = $proc.ExitCode
            TimedOut = $timedOut
            Lines = @($stdout.GetAwaiter().GetResult() -split '\r?\n' | Where-Object { $_ })
            DiagnosticOutput = [bool]$stderr.GetAwaiter().GetResult()
        }
    }
    finally {
        if (!$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
        $proc.Dispose()
    }
}

$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$flags = @('/nologo', '/noconfig', '/platform:x64', '/codepage:65001', '/utf8output', '/main:Spike2Switch',
    "/out:$exe", "/reference:$framework\System.dll", "/reference:$framework\System.Core.dll", "/reference:$framework\WPF\UIAutomationClient.dll",
    "/reference:$framework\WPF\UIAutomationTypes.dll", "/reference:$framework\WPF\WindowsBase.dll")
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
$fallback = $null
try {
    $env:TEMP = $tmp
    $env:TMP = $tmp
    & (Join-Path $framework 'csc.exe') @flags @sources
    if ($LASTEXITCODE -ne 0) { throw 'Spike-2 switch probe compilation failed.' }
    $attempt = Invoke-SwitchProbe -Operation $Mode -DeadlineMs 80000
    if ($Mode -eq 'Switch' -and $attempt.ExitCode -ne 0 -and $attempt.Lines -cnotcontains "restored`tA`tB") {
        $fallback = Invoke-SwitchProbe -Operation Restore -DeadlineMs 15000
    }
}
finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    if (Test-Path -LiteralPath $exe -PathType Leaf) { Remove-Item -LiteralPath $exe }
}

$steps = @($attempt.Lines | ForEach-Object {
    if ($_ -cmatch '^step\t(\d{1,2})\t([AB])\tB\t(\d{1,2})\t(\d{1,2})$') {
        [pscustomobject]@{
            Step = [int]$Matches[1]; Left = $Matches[2]; Right = 'B'; BothIdsMatch = $true
            LeftGeneration = [int]$Matches[3]; RightGeneration = [int]$Matches[4]; PreviousBindingCleared = $true
            SameThreadBothWindows = $Matches[2] -ceq 'B'
        }
    }
})
$result = [pscustomobject]@{
    At = $at.ToString('o'); Mode = $Mode; ExitCode = $attempt.ExitCode; TimedOut = $attempt.TimedOut
    ExactSyntheticIdsConfirmedAtStart = $attempt.Lines -ccontains "preflight`tA`tB"
    CompletedSwitches = $steps.Count; SameThreadBothWindows = @($steps | Where-Object SameThreadBothWindows).Count
    RestoredAB = ($attempt.Lines -ccontains "restored`tA`tB") -or ($fallback.Lines -ccontains "restored`tA`tB")
    TemporaryExecutableRemoved = !(Test-Path -LiteralPath $exe)
    StoppedAt = @($attempt.Lines | Where-Object { $_ -cmatch '^stop\t[a-zA-Z0-9-]{1,64}$' } | ForEach-Object { $_.Substring(5) })
    Diagnostics = @($attempt.Lines | Where-Object { $_ -cmatch '^fingerprint-documents\t\d{1,3}$' -or
        $_ -cmatch '^fingerprint-(?:raw-)?structure\t[AB]\t\d{1,3}\t\d{1,3}$' -or
        $_ -cmatch '^fingerprint-pair-scope\t[AB]\t(?:ControlType\.[A-Za-z]+|none)$' })
    UnexpectedDiagnosticOutput = $attempt.DiagnosticOutput
    NegativeControls = @($attempt.Lines | ForEach-Object {
        if ($_ -cmatch '^negative\t(zero|multiple)\t(\d{1,3})\t(unknown|assigned)\t([a-z-]{1,60})$') {
            [pscustomobject]@{ Case = $Matches[1]; Candidates = [int]$Matches[2]; Binding = $Matches[3]; Reason = $Matches[4] }
        }
    })
    NegativeControlsPassed = $attempt.Lines -ccontains 'negative-controls-complete'
    Steps = $steps
}
$result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $report -Encoding utf8
$result | Select-Object At, Mode, ExitCode, CompletedSwitches, SameThreadBothWindows, RestoredAB, NegativeControlsPassed, StoppedAt
$report
if ($attempt.ExitCode -ne 0) { throw 'Spike-2 switch probe stopped. See the redacted evidence.' }
