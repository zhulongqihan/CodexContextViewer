#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot, [switch]$Yes)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) {
    $InstallRoot = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.ccv-install.json') -PathType Leaf) { $PSScriptRoot }
        else { Join-Path $env:LOCALAPPDATA 'CodexContextViewer' }
}
$explorer = !$Yes -and (Test-ViewerExplorerLaunch 'Uninstall')
try {
    if (!(Test-Path -LiteralPath $InstallRoot)) { [pscustomobject]@{ removed = $false; dataPreserved = $true }; return }
    Invoke-ViewerLocked $InstallRoot {
        $root = Get-ViewerRoot $InstallRoot
        $state = Read-ViewerState $root
        if (!$Yes) {
            Write-Host "安装位置 $root"
            Write-Host '将退出 Viewer，移除已安装的程序版本、启动入口和运行临时文件。'
            if ($state -and $state.mode -ceq 'Daily') { Write-Host '如果这份 Viewer 已设置登录启动，也会移除该启动项。' }
            Write-Host "保留 $(Get-ViewerChild $root 'data') 中的偏好和历史数据。"
            if ((Read-Host '确认卸载 [y/N]') -notmatch '^y(es)?$') { return }
        }
        $released = Stop-Viewer $root
        if ($state -and $state.mode -ceq 'Daily') { Set-ViewerAutoStart $root $false -IgnoreOther | Out-Null }
        Remove-ViewerVersions $root
        Clear-ViewerTree $root 'data\daily\runs'
        Clear-ViewerTree $root 'data\daily\launch-tmp'
        foreach ($asset in $ViewerControls + @('.ccv-state.json')) { [IO.File]::Delete((Get-ViewerChild $root $asset)) }
        if ($explorer) { Write-Host '程序已移除，Viewer 数据已保留。' }
        [pscustomobject]@{ removed = [bool]$state; dataPreserved = $true; released = $released }
    }
} catch {
    if (!$explorer) { throw }
    Write-Host "卸载失败。$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($explorer) { Wait-ViewerConsole }
}
