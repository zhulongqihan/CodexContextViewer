[CmdletBinding()]
param(
    [ValidateSet('Check', 'Fixture', 'Follow')]
    [string]$Mode = 'Check',
    [string]$RunRoot,
    [long]$HostHandle = 0,
    [switch]$ConfirmedSynthetic,
    [ValidateRange(5, 240)]
    [int]$ObserveSeconds = 45
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')

function Assert-LocalDirectory([string]$Path) {
    $candidate = [IO.DirectoryInfo]::new($Path)
    while ($null -ne $candidate) {
        if ($candidate.Exists -and ($candidate.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Directory reparse point: $($candidate.FullName)"
        }
        $candidate = $candidate.Parent
    }
}

$allowedRoot = $ccvRunRoot
$root = if ($RunRoot) { [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($RunRoot)) } else { $allowedRoot }
if ($root -ine $allowedRoot) { throw 'RunRoot must be the dedicated Viewer runtime directory.' }
if ($Mode -eq 'Follow' -and $env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'Live desktop following is disabled for this environment.' }
if ($Mode -eq 'Follow' -and ($HostHandle -le 0 -or !$ConfirmedSynthetic)) {
    throw 'Follow requires the explicit HWND of a confirmed new synthetic window.'
}

$evidenceBase = Join-Path $root 'Overlay'
$name = '{0}-{1}-{2}' -f (Get-Date -Format 'yyyyMMdd-HHmmssfff'), $PID, $Mode.ToLowerInvariant()
$evidence = Join-Path $evidenceBase $name
$build = Join-Path $root "overlay-build-$name"
Assert-LocalDirectory $evidence
Assert-LocalDirectory $build
Assert-LocalDirectory $PSScriptRoot
[IO.Directory]::CreateDirectory($evidence) | Out-Null
[IO.Directory]::CreateDirectory($build) | Out-Null

$oldTemp = $env:TEMP
$oldTmp = $env:TMP
$appIdentity = $null
$lines = @()
$exitCode = $null
$failure = $null
try {
    $env:TEMP = $build
    $env:TMP = $build
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Windows .NET Framework x64 compiler unavailable.' }
    $sources = @('OverlayNative.cs', 'OverlaySurface.cs', 'OverlayProgram.cs', 'OverlayFixture.cs') | ForEach-Object {
        $file = Get-Item -LiteralPath (Join-Path $PSScriptRoot $_)
        if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Source reparse point: $_" }
        $file.FullName
    }
    $exe = Join-Path $build 'ViewerOverlay.exe'
    $options = @('-nologo', '-target:exe', '-platform:x64', '-optimize+', '-codepage:65001',
        "-out:$exe", '-r:System.Windows.Forms.dll', '-r:System.Drawing.dll')
    $compilerOutput = @(& $compiler @options @sources 2>&1)
    if ($LASTEXITCODE -ne 0) { throw ($compilerOutput -join [Environment]::NewLine) }
    $arguments = @($Mode.ToLowerInvariant())
    if ($Mode -eq 'Fixture') {
        $arguments += $evidence
    } else {
        $app = @(Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop)
        if ($app.Count -ne 1) { throw 'Expected one registered OpenAI.Codex package.' }
        $appIdentity = [ordered]@{
            name = $app[0].Name
            version = $app[0].Version.ToString()
            architecture = $app[0].Architecture.ToString()
        }
        if ($Mode -eq 'Follow') { $arguments += $HostHandle.ToString([cultureinfo]::InvariantCulture) }
        $arguments += $app[0].PackageFullName
        if ($Mode -eq 'Follow') { $arguments += $ObserveSeconds.ToString([cultureinfo]::InvariantCulture) }
    }
    Push-Location -LiteralPath $build
    try {
        $lines = @(& $exe @arguments 2>&1 | ForEach-Object { $_.ToString() })
        $exitCode = $LASTEXITCODE
    } finally {
        Pop-Location
    }
} catch {
    $failure = $_.Exception.Message
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    Assert-LocalDirectory $build
    $checkedBuild = (Resolve-Path -LiteralPath $build).ProviderPath
    $expected = [IO.Path]::GetFullPath($build)
    if ($checkedBuild -ine $expected -or [IO.Path]::GetDirectoryName($checkedBuild) -ine $allowedRoot) {
        throw 'Unexpected build directory. Cleanup skipped.'
    }
    $links = @(Get-ChildItem -LiteralPath $checkedBuild -Force -Recurse |
        Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
    if ($links.Count -ne 0) { throw 'Build contains reparse points. Cleanup skipped.' }
    Remove-Item -LiteralPath $checkedBuild -Recurse -Force
}

$summary = @($lines -match '^summary=closed\|')
$summaryFailed = $false
if ($Mode -in 'Fixture', 'Follow') {
    $summaryFailed = $summary.Count -ne 1 -or $summary[0] -notmatch '\|hooksReleased=True\|.*\|peakAnchorErrorDip=([0-9.]+)\|'
    if (!$summaryFailed) {
        $summaryFailed = [double]::Parse($Matches[1], [cultureinfo]::InvariantCulture) -gt 4
    }
}
$status = if ($failure -or $exitCode -ne 0 -or $summaryFailed -or @($lines -match '^fixture=.*\|passed=False$').Count) {
    'failed'
} elseif ($Mode -eq 'Follow' -and -not @($lines -match '^state=visible\|').Count) {
    'no-visible-samples'
} else {
    'passed'
}
$record = [ordered]@{
    mode = $Mode
    status = $status
    package = $appIdentity
    exitCode = $exitCode
    buildRemoved = !(Test-Path -LiteralPath $build)
    error = $failure
    observations = $lines
    reportPath = Join-Path $evidence 'result.json'
}
$record | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $record.reportPath -Encoding utf8
[pscustomobject]$record
