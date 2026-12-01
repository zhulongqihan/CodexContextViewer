[CmdletBinding()]
param(
    [ValidateSet('Discover', 'Switch', 'Restore')][string]$Mode = 'Discover',
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9A-Fa-f]+$')][string]$LeftWindow,
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9A-Fa-f]+$')][string]$RightWindow
)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
if ($env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'Live chat switching is disabled for this environment.' }
$run = $ccvRunRoot
$tmp = Join-Path $run 'tmp'
$evidence = Join-Path $run 'evidence'
$stamp = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8)).ToString('yyyyMMdd_HHmmssfff')
$exe = Join-Path $tmp "Probe-TwentySwitches-$stamp.exe"
$report = Join-Path $evidence "UIA-Switch-$stamp.json"
$sources = @('Probe-WindowIdentity.cs', 'Probe-TwentySwitches.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
foreach ($path in (@($tmp, $evidence, $exe, $report) + $sources)) { Assert-ViewerDevPath $path }
foreach ($directory in @($tmp, $evidence)) { [IO.Directory]::CreateDirectory($directory) | Out-Null }
if ((Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $report)) { throw 'Attempt output already exists.' }

$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$flags = @('/nologo', '/noconfig', '/platform:x64', '/codepage:65001', '/utf8output', '/main:ProbeTwentySwitches',
    "/out:$exe", "/reference:$framework\System.dll", "/reference:$framework\WPF\UIAutomationClient.dll",
    "/reference:$framework\WPF\UIAutomationTypes.dll", "/reference:$framework\WPF\WindowsBase.dll")
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
try {
    $env:TEMP = $tmp
    $env:TMP = $tmp
    & (Join-Path $framework 'csc.exe') @flags @sources
    if ($LASTEXITCODE -ne 0) { throw 'Switch probe compilation failed.' }
    $lines = @(& $exe $Mode.ToLowerInvariant() $LeftWindow.Substring(2) $RightWindow.Substring(2))
    $code = $LASTEXITCODE
}
finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    if (Test-Path -LiteralPath $exe -PathType Leaf) { Remove-Item -LiteralPath $exe }
}

$steps = @($lines | Where-Object { $_ -like "step`t*" } | ForEach-Object {
    $cells = $_.Split("`t")
    [pscustomobject]@{ Step = [int]$cells[1]; LeftMarker = $cells[2]; LeftIdentity = $cells[3]; RightMarker = $cells[4]; RightIdentity = $cells[5] }
})
$result = [pscustomobject]@{
    At = $stamp
    Mode = $Mode
    ExitCode = $code
    CompletedSwitches = $steps.Count
    SameSyntheticThreadBothWindows = @($steps | Where-Object { $_.LeftMarker -eq $_.RightMarker }).Count
    RestoredSyntheticMarkers = $lines -contains "restored`tA`tB"
    TemporaryExecutableRemoved = !(Test-Path -LiteralPath $exe)
    Steps = $steps
    PreflightAndOutcome = @($lines | Where-Object { $_ -notlike "step`t*" })
}
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $report -Encoding utf8
$result | Select-Object At, Mode, ExitCode, CompletedSwitches, SameSyntheticThreadBothWindows, RestoredSyntheticMarkers, TemporaryExecutableRemoved
$report
if ($code -ne 0) { throw 'Switch probe stopped at its safety guard. See the redacted report.' }
