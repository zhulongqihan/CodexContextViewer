#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string[]]$SyntheticReferences,
    [ValidatePattern('^0x[0-9A-Fa-f]+$')][string[]]$SyntheticWindows
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$sourceRoot = $ccvSourceRoot
$runRoot = $ccvRunRoot
$evidenceRoot = Join-Path $runRoot 'evidence'
$probeRoot = Join-Path $sourceRoot 'spike'
$dataProbe = Join-Path $probeRoot 'Spike2-Data.py'
foreach ($path in @($sourceRoot, $PSScriptRoot, $probeRoot, $evidenceRoot, $dataProbe)) { Assert-ViewerDevPath $path }
if ($env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'Rollout access is disabled for this environment.' }
if ($SyntheticReferences.Count -ne 2) { throw 'Two exact synthetic references are required.' }
if ($SyntheticWindows.Count -notin 0, 2) { throw 'Supply two confirmed synthetic HWNDs together.' }
[IO.Directory]::CreateDirectory($evidenceRoot) | Out-Null

$inputJson = ConvertTo-Json -InputObject $SyntheticReferences -Compress
$body = $inputJson | python -X utf8 -I -B $dataProbe --bundle --run-root $runRoot
if ($LASTEXITCODE -ne 0) { throw 'The exact read stopped at a storage guard.' }
$bundle = ConvertFrom-Json -InputObject $body
if ($bundle.evidence.access.openedAndVerifiedRollouts -ne 2 -or $bundle.index.Count -ne 2) {
    throw 'Both independently authorized records must be verified.'
}

$stamp = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(8))
$dataResult = [ordered]@{
    asOf = $stamp.ToString('o')
    targetStoreVersion = [string](Get-AppxPackage -Name OpenAI.Codex).Version
    data = $bundle.evidence
}
$evidencePath = Join-Path $evidenceRoot ('Spike2-Data-' + $stamp.ToString('yyyyMMdd_HHmmssfff') + '.json')
$stream = [IO.File]::Open($evidencePath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
    $json = $dataResult | ConvertTo-Json -Depth 12
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $stream.Write($bytes, 0, $bytes.Length)
}
finally { $stream.Dispose() }
$evidencePath

if ($SyntheticWindows.Count -eq 2) {
    $indexJson = ConvertTo-Json -InputObject $bundle.index -Compress -Depth 4
    $target = @{ LeftWindow = $SyntheticWindows[0]; RightWindow = $SyntheticWindows[1]; IndexJson = $indexJson }
    $switch = Join-Path $probeRoot 'Spike2-Switch.ps1'
    & $switch -Mode Discover @target
    & $switch -Mode NegativeControls @target
    & $switch -Mode Switch @target
}
