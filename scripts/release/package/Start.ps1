#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
Invoke-ViewerLocked $InstallRoot {
    $root = Get-ViewerRoot $InstallRoot
    $state = Read-ViewerState $root
    if (!$state) { throw 'Install Viewer first.' }
    $running = Get-ViewerRun $root
    if ($running -and $running.id -cne $state.active) {
        Get-ViewerVersion $root $state.active -VerifyFiles | Out-Null
        Stop-Viewer $root | Out-Null
    }
    Start-Viewer $root $state.active $state.mode
    Save-ViewerUpdateCheck $root
    Get-ViewerStatus $root
}
