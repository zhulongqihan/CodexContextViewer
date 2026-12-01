#Requires -Version 5.1
param([string]$InstallRoot)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
$root = Get-ViewerRoot $InstallRoot
$exe = Invoke-ViewerLocked $root {
    $state = Read-ViewerState $root
    if (!$state) { throw 'Install Viewer first.' }
    $version = Get-ViewerVersion $root $state.active -VerifyFiles
    Get-ViewerChild $version.path 'ccv-host.exe'
}
& $exe --portable-root $root --m3-cli @args
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
