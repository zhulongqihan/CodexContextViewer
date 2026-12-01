#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot, [switch]$Enable, [switch]$Disable)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
if ($Enable -and $Disable) { throw 'Choose one startup action.' }
if (!$Enable -and !$Disable) {
    $choice = Read-Host 'Type y to enable Viewer at Windows sign-in, n to disable, or Enter to cancel'
    $Enable = $choice -ieq 'y'
    $Disable = $choice -ieq 'n'
    if (!$Enable -and !$Disable) { return }
}
Invoke-ViewerLocked $InstallRoot {
    $root = Get-ViewerRoot $InstallRoot
    $state = Read-ViewerState $root
    if ($Enable -and (!$state -or $state.mode -cne 'Daily')) { throw 'Sign-in launch requires a daily Viewer installation.' }
    Set-ViewerAutoStart $root ([bool]$Enable)
}
