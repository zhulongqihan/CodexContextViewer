#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot, [switch]$Enable, [switch]$Disable)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
if ($Enable -and $Disable) { throw '请只选择 -Enable 或 -Disable。' }
$explorer = !$Enable -and !$Disable -and (Test-ViewerExplorerLaunch 'AutoStart')
try {
    Invoke-ViewerLocked $InstallRoot {
        $root = Get-ViewerRoot $InstallRoot
        $state = Read-ViewerState $root
        if (!$Enable -and !$Disable) {
            $startup = Get-ViewerAutoStart $root
            if (!$explorer) { $startup; return }
            $description = if ($startup.enabled) { '已启用' } elseif ($startup.ownedByAnother) { '由另一处 Viewer 安装管理' } else { '已禁用' }
            Write-Host "当前用户登录时启动本 Viewer。$description。"
            if ($startup.ownedByAnother) { return }
            $choice = Read-Host '输入 enable 启用，输入 disable 禁用，或按回车退出'
            $Enable = $choice -ieq 'enable'
            $Disable = $choice -ieq 'disable'
            if (!$Enable -and !$Disable) { return }
        }
        if ($Enable -and (!$state -or $state.mode -cne 'Daily')) { throw '登录时启动仅适用于日常模式的 Viewer。' }
        $startup = Set-ViewerAutoStart $root ([bool]$Enable)
        if ($explorer) {
            $description = if ($startup.enabled) { '已启用' } else { '已禁用' }
            Write-Host "当前用户登录时启动本 Viewer。$description。"
        } else { $startup }
    }
} catch {
    if (!$explorer) { throw }
    Write-Host "无法设置登录启动。$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($explorer) { Wait-ViewerConsole }
}
