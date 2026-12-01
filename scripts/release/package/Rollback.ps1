#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot, [switch]$Yes)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
$explorer = !$Yes -and (Test-ViewerExplorerLaunch 'Rollback')
try {
    Invoke-ViewerLocked $InstallRoot {
        $root = Get-ViewerRoot $InstallRoot
        $state = Read-ViewerState $root
        if (!$state -or !$state.previous) { throw '没有可恢复的已安装版本。' }
        $current = Get-ViewerVersion $root $state.active
        $previous = Get-ViewerVersion $root $state.previous -VerifyFiles
        Write-Host "当前版本 $($current.metadata.version) → 回滚到 $($previous.metadata.version)（$($previous.metadata.channel)）"
        if (!$Yes -and (Read-Host "确认切换到 $($previous.metadata.version) 并重新启动 Viewer [y/N]") -notmatch '^y(es)?$') { return }
        Switch-ViewerVersion $root $state.previous $previous.metadata.channel $state.mode
    }
} catch {
    if (!$explorer) { throw }
    Write-Host "回滚失败。$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($explorer) { Wait-ViewerConsole }
}
