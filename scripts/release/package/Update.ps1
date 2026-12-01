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
$explorer = !$Yes -and !$CheckOnly -and !$Remember -and (Test-ViewerExplorerLaunch 'Update')
try {
    if (!$Archive -or !$Sha256) {
        if ($Yes -or $CheckOnly -or $Remember) { throw '请同时提供 -Archive 和 -Sha256。' }
        Write-Host '从 GitHub Releases 下载新版 Windows x64 ZIP 和同一版本的 SHA256SUMS.txt。'
        Write-Host 'https://github.com/zhulongqihan/CodexContextViewer/releases'
        Write-Host '在安装目录运行 .\Update.ps1 -Archive <ZIP 路径> -Sha256 <发布的 SHA256> -CheckOnly 可先检查。'
        if (!$explorer) { return }
        if (!$Archive) { $Archive = (Read-Host '输入 ZIP 的完整路径，或按回车退出').Trim().Trim('"') }
        if (!$Archive) { return }
        if (!$Sha256) { $Sha256 = (Read-Host '粘贴 SHA256SUMS.txt 中对应 ZIP 的 64 位 SHA256，或按回车退出').Trim() }
        if (!$Sha256) { return }
    }
    Invoke-ViewerLocked $InstallRoot {
        $root = Get-ViewerRoot $InstallRoot
        Write-Host '正在校验 ZIP 的 SHA256 和安装包内容…'
        try { $check = Test-ViewerUpdate $root $Archive $Sha256 -Remember:$Remember }
        catch {
            Write-ViewerUpdateSummary $root $null
            throw
        }
        Write-ViewerUpdateSummary $root $check
        Write-Host "SHA256 校验通过。当前版本 $($check.installed) → 候选版本 $($check.candidate)（$($check.channel)）"
        if (!$check.available) { Write-Host '候选版本未高于当前版本。'; $check; return }
        if ($CheckOnly) { $check; return }
        if (!$Yes -and (Read-Host '确认升级并重新启动 Viewer [y/N]') -notmatch '^y(es)?$') { $check; return }
        $activated = Test-ViewerUpdate $root $Archive $Sha256 -Apply
        if ($activated.active) {
            $check.available = $false
            Write-ViewerUpdateSummary $root $check
        }
        $activated
    }
} catch {
    if (!$explorer) { throw }
    Write-Host "更新失败。$($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    if ($explorer) { Wait-ViewerConsole }
}
