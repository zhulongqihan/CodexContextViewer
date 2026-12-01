#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'CodexContextViewer'),
    [ValidateSet('stable', 'preview')][string]$Channel = 'stable',
    [ValidateSet('Daily', 'Standalone')][string]$RuntimeMode = 'Daily',
    [switch]$Yes,
    [switch]$NoStart,
    [switch]$Force,
    [switch]$Silent
)

. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
$unattended = $Yes -or $Force -or $Silent
$explorer = !$unattended -and (Test-ViewerExplorerLaunch 'Install')
try {
    if (![Environment]::Is64BitOperatingSystem) { throw '此安装包需要 Windows x64。' }
    if (!$Silent) { Write-Host '正在检查 Microsoft Edge WebView2 Runtime…' }
    $webView2 = Get-ViewerWebViewRuntime
    if (!$webView2) {
        throw '缺少 Microsoft Edge WebView2 Runtime。请安装 Microsoft 官方的 Evergreen x64 运行时后重试。https://developer.microsoft.com/microsoft-edge/webview2/'
    }
    if (!$Silent) { Write-Host "已找到 WebView2 Runtime $webView2，正在校验安装包…" }
    $package = Get-ViewerPackage $PSScriptRoot
    if (!$PSBoundParameters.ContainsKey('Channel')) { $Channel = $package.metadata.channel }
    if ($package.metadata.channel -cne $Channel) { throw '安装包与指定的发布渠道不匹配。' }
    if (!$unattended) {
        Write-Host "安装版本 $($package.metadata.version)（$Channel），位置 $InstallRoot"
        if (!$explorer) {
            throw '请在资源管理器中打开 Install.cmd 确认，或在终端执行 .\Install.ps1 -Yes。'
        }
        if ((Read-Host '确认安装 [y/N]') -notmatch '^y(es)?$') { Write-Host '已取消安装。'; return }
    }
    if (!$Silent) { Write-Host '正在安装程序文件和启动入口…' }
    $result = Invoke-ViewerLocked $InstallRoot {
        $root = Get-ViewerRoot $InstallRoot -Initialize
        $current = Read-ViewerState $root
        if ($current) {
            $active = Get-ViewerVersion $root $current.active
            if ([version]$package.metadata.version -lt [version]$active.metadata.version) { throw '要恢复已安装的早期版本，请使用 Rollback.cmd。' }
        }
        Install-ViewerVersion $root $PSScriptRoot $package
        Install-ViewerForwarders $root $package
        if (!$NoStart -and !$Silent) { Write-Host '正在启动 Viewer 并等待就绪…' }
        Switch-ViewerVersion $root $package.id $Channel $RuntimeMode -NoStart:$NoStart |
            Add-Member -NotePropertyMembers @{ installRoot = $root; webView2Version = $webView2 } -PassThru
    }
    if (!$Silent) {
        $run = if ($result.running) { "已运行（PID $($result.pid)）" } else { '等待启动' }
        Write-Host "安装完成。版本 $($result.version)，$run。"
        Write-Host "安装位置 $($result.installRoot)"
        Write-Host '使用 Start.cmd 启动，使用 Status.cmd 查看状态。'
    }
    $result
} catch {
    if (!$explorer) { throw }
    Write-Host "安装失败。$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($explorer) { Wait-ViewerConsole }
}
