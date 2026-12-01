#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot, [switch]$Yes)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) {
    $InstallRoot = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.ccv-install.json') -PathType Leaf) { $PSScriptRoot }
        else { Join-Path $env:LOCALAPPDATA 'CodexContextViewer' }
}
if (!(Test-Path -LiteralPath $InstallRoot)) { [pscustomobject]@{ removed = $false; dataPreserved = $true }; return }
if (!$Yes -and (Read-Host "Uninstall Viewer at $InstallRoot and retain its data? [y/N]") -notmatch '^y(es)?$') { return }
Invoke-ViewerLocked $InstallRoot {
    $root = Get-ViewerRoot $InstallRoot
    $state = Read-ViewerState $root
    $released = Stop-Viewer $root
    if ($state -and $state.mode -ceq 'Daily') { Set-ViewerAutoStart $root $false -IgnoreOther | Out-Null }
    Remove-ViewerVersions $root
    Clear-ViewerTree $root 'data\daily\runs'
    Clear-ViewerTree $root 'data\daily\launch-tmp'
    foreach ($asset in $ViewerControls + @('.ccv-state.json')) { [IO.File]::Delete((Get-ViewerChild $root $asset)) }
    [pscustomobject]@{ removed = [bool]$state; dataPreserved = $true; released = $released }
}
