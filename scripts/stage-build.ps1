#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Offline)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
. (Join-Path $PSScriptRoot 'viewer-build-evidence.ps1')

$builds = Join-Path $ccvRunRoot 'daily/builds'
$bundle = Join-Path $builds (Get-Date -Format 'yyyyMMdd_HHmmssfff')
Assert-ViewerDevPath $bundle
if (Test-Path -LiteralPath $bundle) { throw 'The staged build directory already exists.' }
$before = Get-ViewerSourceSha $ccvSourceRoot
[IO.Directory]::CreateDirectory($bundle) | Out-Null
$prior = Use-ViewerDevEnvironment @{}
try {
    & (Join-Path $ccvSourceRoot 'identity/build.ps1') -OutputDirectory $bundle | Out-Host
    $compiled = & (Join-Path $ccvSourceRoot 'src-tauri/build.ps1') -Release -Staged -Offline:$Offline
    Copy-Item -LiteralPath $compiled.FullName -Destination (Join-Path $bundle 'ccv-host.exe')
    $sealed = Get-ViewerBuildEvidence $bundle $ccvSourceRoot
    if ($before -cne $sealed.sourceSha256) { throw 'Viewer source changed while building.' }
    $sealed | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $bundle 'viewer-build-evidence.json') -Encoding utf8NoBOM
    [pscustomobject]$sealed
} finally { Restore-ViewerDevEnvironment $prior }
