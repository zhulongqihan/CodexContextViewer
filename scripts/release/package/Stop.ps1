#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
Invoke-ViewerLocked $InstallRoot {
    $root = Get-ViewerRoot $InstallRoot
    $report = Stop-Viewer $root
    [pscustomobject]@{ running = $false; result = $report }
}
