#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
Invoke-ViewerLocked $InstallRoot { Get-ViewerStatus (Get-ViewerRoot $InstallRoot) }
