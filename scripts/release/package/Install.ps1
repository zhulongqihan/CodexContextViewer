#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'CodexContextViewer'),
    [ValidateSet('stable', 'preview')][string]$Channel = 'stable',
    [ValidateSet('Daily', 'Standalone')][string]$RuntimeMode = 'Daily',
    [switch]$Yes,
    [switch]$NoStart
)

. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (![Environment]::Is64BitOperatingSystem) { throw 'This Viewer package requires Windows x64.' }
$package = Get-ViewerPackage $PSScriptRoot
if (!$PSBoundParameters.ContainsKey('Channel')) { $Channel = $package.metadata.channel }
if ($package.metadata.channel -cne $Channel) { throw 'The package does not match the requested channel.' }
if (!$Yes -and (Read-Host "Install Viewer $($package.metadata.version) ($Channel) at $InstallRoot? [y/N]") -notmatch '^y(es)?$') { return }
Invoke-ViewerLocked $InstallRoot {
    $root = Get-ViewerRoot $InstallRoot -Initialize
    $current = Read-ViewerState $root
    if ($current) {
        $active = Get-ViewerVersion $root $current.active
        if ([version]$package.metadata.version -lt [version]$active.metadata.version) { throw 'Use Rollback for an installed earlier version.' }
    }
    Install-ViewerVersion $root $PSScriptRoot $package
    Install-ViewerForwarders $root $package
    Switch-ViewerVersion $root $package.id $Channel $RuntimeMode -NoStart:$NoStart
}
