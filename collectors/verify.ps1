#Requires -Version 7.0
[CmdletBinding()]
param([string[]]$SyntheticReferences, [string]$FixtureRoot, [ValidateRange(0,120)][int]$ObserveSeconds = 0, [switch]$Offline)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
$runtime = $ccvRunRoot
$cargoHome = Join-Path $runtime 'm1-cargo'
$target = Join-Path $runtime 'collector-target'
$tmp = Join-Path $runtime 'm1-build-tmp'
$fixtures = Join-Path $runtime 'collectors'
if ($SyntheticReferences -or $FixtureRoot -or $ObserveSeconds) {
    if ($SyntheticReferences.Count -ne 2 -or !$FixtureRoot) { throw 'Supply two synthetic references and a Viewer-owned fixture root.' }
    $FixtureRoot = [IO.Path]::GetFullPath($FixtureRoot)
    if (!$FixtureRoot.StartsWith($runtime + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Use a fixture root beneath CCV_RUN_ROOT.' }
    Assert-ViewerDevPath $FixtureRoot
    if (!(Test-Path -LiteralPath $FixtureRoot -PathType Container)) { throw 'The synthetic fixture root does not exist.' }
}
foreach ($path in @($cargoHome,$target,$tmp,$fixtures)) { Assert-ViewerDevPath $path }
foreach ($path in @($cargoHome,$target,$tmp,$fixtures)) { [IO.Directory]::CreateDirectory($path) | Out-Null }

$toolchain = Get-ViewerDevRustTools
$settings = @{
    CARGO_HOME = $cargoHome
    CARGO_TARGET_DIR = $target
    CARGO_TERM_COLOR = 'never'
    RUSTC = $toolchain.Rustc
    RUSTDOC = $toolchain.Rustdoc
    TEMP = $tmp
    TMP = $tmp
    CCV_M1_COLLECTOR_REFERENCES = if ($SyntheticReferences) { ConvertTo-Json -InputObject $SyntheticReferences -Compress }
    CCV_M1_COLLECTOR_OBSERVE_SECONDS = $ObserveSeconds.ToString()
    CCV_TEST_CODEX_HOME = if ($FixtureRoot) { $FixtureRoot }
    CCV_DISABLE_ROLLOUTS = if (!$FixtureRoot) { '1' }
}
$prior = Use-ViewerDevEnvironment $settings
try {
    $argumentList = @('test','--manifest-path',(Join-Path $PSScriptRoot 'Cargo.toml'),'--lib')
    if ($Offline) { $argumentList += '--offline' }
    if ($SyntheticReferences) { $argumentList += @('exact_desktop_pairs','--','--ignored','--nocapture') }
    else { $argumentList += @('--','--nocapture') }
    & $toolchain.Cargo @argumentList
    if ($LASTEXITCODE -ne 0) { throw "Collector evidence failed ($LASTEXITCODE)." }
} finally {
    Restore-ViewerDevEnvironment $prior
}

