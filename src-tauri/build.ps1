#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Fetch, [switch]$Release, [switch]$Offline, [switch]$Test, [switch]$Staged)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
$source = $PSScriptRoot
$runtime = $ccvRunRoot
$cargoHome = Join-Path $runtime 'm1-cargo'
$target = Join-Path $runtime $(if ($Staged) { 'daily-target' } else { 'm1-target' })
$temp = Join-Path $runtime 'm1-build-tmp'
foreach ($path in @($source,$cargoHome,$target,$temp)) { Assert-ViewerDevPath $path }
foreach ($path in @($cargoHome,$target,$temp)) { [IO.Directory]::CreateDirectory($path) | Out-Null }
$toolchain = Get-ViewerDevRustTools

$settings = @{
    CARGO_HOME = $cargoHome
    CARGO_TARGET_DIR = $target
    CARGO_TERM_COLOR = 'never'
    RUSTC = $toolchain.Rustc
    RUSTDOC = $toolchain.Rustdoc
    TEMP = $temp
    TMP = $temp
}
if ($Release -and !$Fetch) {
    $separator = [string][char]0x1f
    $flags = if ($env:CARGO_ENCODED_RUSTFLAGS) { $env:CARGO_ENCODED_RUSTFLAGS.Split([char]0x1f) }
        elseif ($env:RUSTFLAGS) { $env:RUSTFLAGS -split '\s+' | Where-Object { $_ } }
    $flags = @($flags | Where-Object { $_ })
    $mappings = @(
        @{ BuildPath=$env:USERPROFILE; PublicPath='/ccv-build/profile' }
        @{ BuildPath=(Split-Path -LiteralPath (Split-Path -LiteralPath $toolchain.Rustc)); PublicPath='/ccv-build/toolchain' }
        @{ BuildPath=$runtime; PublicPath='/ccv-build/runtime' }
        @{ BuildPath=$ccvSourceRoot; PublicPath='/ccv-build/source' }
    )
    foreach ($mapping in $mappings) {
        if (!$mapping.BuildPath) { continue }
        $path = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($mapping.BuildPath))
        foreach ($spelling in (@($path, $path.Replace('\','/')) | Select-Object -Unique)) {
            $flags += '--remap-path-prefix', "$spelling=$($mapping.PublicPath)"
        }
    }
    $settings.CARGO_ENCODED_RUSTFLAGS = $flags -join $separator
}
$old = Use-ViewerDevEnvironment $settings
try {
    if ($Fetch -and $Test) { throw 'Choose Fetch or Test.' }
    $command = if ($Fetch) { 'fetch' } elseif ($Test) { 'test' } else { 'build' }
    $arguments = @($command, '--manifest-path', (Join-Path $source 'Cargo.toml'))
    if ($Release -and !$Fetch) { $arguments += '--release', '--features', 'custom-protocol' }
    if ($Offline) { $arguments += '--offline' }
    $arguments += '--locked'
    & $toolchain.Cargo @arguments
    if ($LASTEXITCODE -ne 0) { throw "Cargo $command exited $LASTEXITCODE." }
    if (!$Fetch -and !$Test) {
        $profile = if ($Release) { 'release' } else { 'debug' }
        Get-Item -LiteralPath (Join-Path $target "$profile/ccv-host.exe")
    }
}
finally {
    Restore-ViewerDevEnvironment $old
}
