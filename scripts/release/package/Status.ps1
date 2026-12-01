#Requires -Version 5.1
[CmdletBinding()]
param([string]$InstallRoot, [switch]$Human)
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if (!$InstallRoot) { $InstallRoot = $PSScriptRoot }
$explorer = Test-ViewerExplorerLaunch 'Status'
try {
    $status = Invoke-ViewerLocked $InstallRoot { Get-ViewerStatus (Get-ViewerRoot $InstallRoot) }
    if (!$explorer -and !$Human) { $status; return }
    $runtime = if ($status.running) { if ($status.ready) { '正在运行，已就绪' } else { '正在启动' } } else { '未运行' }
    $follow = @{
        stopped = '未启动'; 'not-applicable' = '独立模式'; waiting = '等待 Codex 窗口';
        following = '正在跟随'; paused = '采集已暂停'; unavailable = '暂不可用'
    }[$status.follow]
    $processId = if ($status.pid) { $status.pid } else { '—' }
    Write-Host 'Codex Context Viewer 状态'
    Write-Host "运行  $runtime"
    Write-Host "PID   $processId"
    Write-Host "版本  $($status.version)"
    Write-Host "跟随  $follow"
} catch {
    if (!$explorer) { throw }
    Write-Host "读取状态失败。$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($explorer) { Wait-ViewerConsole }
}
