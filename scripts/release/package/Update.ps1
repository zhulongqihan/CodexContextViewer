#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$InstallRoot,
    [string]$Archive,
    [string]$Sha256,
    [switch]$CheckOnly,
    [switch]$Remember,
    [switch]$Yes
)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
if (!$Archive) { $Archive = Read-Host 'Full path to the Viewer ZIP' }
if (!$Sha256) { $Sha256 = Read-Host 'Published SHA256 (64 hexadecimal digits)' }
Invoke-ViewerLocked $InstallRoot {
    $root = Get-ViewerRoot $InstallRoot
    try { $check = Test-ViewerUpdate $root $Archive $Sha256 -Remember:$Remember }
    catch {
        Write-ViewerUpdateSummary $root $null
        throw
    }
    Write-ViewerUpdateSummary $root $check
    if ($CheckOnly -or !$check.available) { $check; return }
    if (!$Yes -and (Read-Host "Activate Viewer $($check.candidate) ($($check.channel)) now? [y/N]") -notmatch '^y(es)?$') { $check; return }
    $activated = Test-ViewerUpdate $root $Archive $Sha256 -Apply
    if ($activated.active) {
        $check.available = $false
        Write-ViewerUpdateSummary $root $check
    }
    $activated
}
