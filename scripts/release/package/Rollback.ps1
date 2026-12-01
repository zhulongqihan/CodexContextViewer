#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot, [switch]$Yes)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
if (!$Yes -and (Read-Host 'Restart the previous installed Viewer version? [y/N]') -notmatch '^y(es)?$') { return }
Invoke-ViewerLocked $InstallRoot {
    $root = Get-ViewerRoot $InstallRoot
    $state = Read-ViewerState $root
    if (!$state -or !$state.previous) { throw 'There is no previous installed Viewer version.' }
    $previous = Get-ViewerVersion $root $state.previous
    Switch-ViewerVersion $root $state.previous $previous.metadata.channel $state.mode
}
