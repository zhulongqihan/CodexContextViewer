#Requires -Version 7.0
[CmdletBinding()]
param([switch]$Stop,[switch]$Status,[switch]$Build,[switch]$Restart,[string]$BuildDirectory,[switch]$MetadataOnly)

$ErrorActionPreference = 'Stop'
if (@($Stop,$Status,$Build,$Restart | Where-Object { $_ }).Count -gt 1 -or ($BuildDirectory -and !$Restart)) { throw '请选择启动、停止、状态、重新构建或重启。' }
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$source = $ccvSourceRoot
$runtime = $ccvRunRoot
$disableRollouts = [bool]($MetadataOnly -or $env:CCV_DISABLE_ROLLOUTS -eq '1')
$daily = Join-Path $runtime 'daily'
$runs = Join-Path $daily 'runs'
$record = Join-Path $daily 'current.json'
$builds = Join-Path $daily 'builds'
$activeBuild = Join-Path $daily 'active-build.txt'
$exe = Join-Path $runtime 'm1-target\debug\ccv-host.exe'
$helper = Join-Path $runtime 'build\ContextViewer.Identity.exe'
$native = Join-Path $runtime 'build\ContextViewer.Identity.Native.dll'

foreach ($path in @($runs,$record,$exe,$helper,$native,$builds,$activeBuild)) { Assert-ViewerDevPath $path }

function Resolve-Build([string]$Directory) {
    $folder = [IO.Path]::GetFullPath($Directory)
    if ((Split-Path -LiteralPath $folder) -ine $builds -or (Split-Path -Leaf $folder) -cnotmatch '^\d{8}_\d{9}$') {
        throw '构建目录必须位于 Viewer 自有版本目录。'
    }
    foreach ($name in @('ccv-host.exe','ContextViewer.Identity.exe','ContextViewer.Identity.Native.dll')) {
        $file = Join-Path $folder $name
        Assert-ViewerDevPath $file
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Viewer 切换构建所需文件不完整。' }
    }
    $folder
}

function Read-Instance {
    if (!(Test-Path -LiteralPath $record -PathType Leaf)) { return $null }
    $saved = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json -AsHashtable
    $folder = [IO.Path]::GetFullPath([string]$saved.run)
    if ((Split-Path -LiteralPath $folder) -ine $runs -or (Split-Path -Leaf $folder) -cnotmatch '^[0-9]{8}_[0-9]{9}-[a-f0-9]{8}$') {
        throw '现有 Viewer 实例记录的目录不在运行范围内。'
    }
    Assert-ViewerDevPath $folder
    $process = Get-Process -Id ([int]$saved.pid) -ErrorAction SilentlyContinue
    $expected = if ($saved.executable -and $saved.executable -ine $exe) {
        Join-Path (Resolve-Build (Split-Path -LiteralPath ([string]$saved.executable))) 'ccv-host.exe'
    } else { $exe }
    if ($process -and !$process.HasExited -and $process.Path -ieq $expected -and $process.StartTime.ToUniversalTime().Ticks -eq [long]$saved.started) {
        return @{ process=$process; run=$folder; executable=$expected; rolloutsDisabled=($saved.rolloutsDisabled -eq $true) }
    }
    $null
}

function Read-RunState($Instance, [string]$Name, [string]$Allowed) {
    $marker = Join-Path $Instance.run $Name
    Assert-ViewerDevPath $marker
    try {
        if (!(Test-Path -LiteralPath $marker -PathType Leaf)) { return }
        $value = [IO.File]::ReadAllText($marker).Trim()
        if ($value -cmatch $Allowed) { $value }
    } catch [IO.IOException] { }
}

function Release-Instance($Instance) {
    $marker = Join-Path $Instance.run 'gate-stop.tmp'
    Assert-ViewerDevPath $marker
    [IO.File]::WriteAllText($marker, 'stop')
    if (!$Instance.process.WaitForExit(18000)) { throw 'Viewer 尚在退出，请稍后再查询状态。' }
    $result = Join-Path $Instance.run 'result.json'
    if (!(Test-Path -LiteralPath $result -PathType Leaf)) { throw '退出记录未生成。' }
    $report = Get-Content -Raw -LiteralPath $result | ConvertFrom-Json
    if (!$report.watchReleased -or !$report.supervisor.webviewAndTemporaryDirectoriesRemoved -or $report.supervisor.remainingJobProcesses -ne 0) {
        throw 'Viewer 的退出记录仍有未释放资源。'
    }
    if (Test-Path -LiteralPath $record -PathType Leaf) { [IO.File]::Delete($record) }
    $result
}

function Start-Instance([string]$Executable, [bool]$WithoutRollouts) {
    [IO.Directory]::CreateDirectory($runs) | Out-Null
    $token = [Guid]::NewGuid().ToString('N').Substring(0,8)
    $path = Join-Path $runs ((Get-Date -Format 'yyyyMMdd_HHmmssfff') + '-' + $token)
    Assert-ViewerDevPath $path
    $launch = [Diagnostics.ProcessStartInfo]::new($Executable)
    $launch.WorkingDirectory = $daily
    $launch.UseShellExecute = $false
    $launch.CreateNoWindow = $true
    foreach ($arg in @('--daily','--run-root',$path)) { $launch.ArgumentList.Add($arg) }
    $launch.Environment['TEMP'] = $daily
    $launch.Environment['TMP'] = $daily
    $paths = Get-ViewerDevEnvironment
    foreach ($key in $paths.Keys) { $launch.Environment[$key] = $paths[$key] }
    foreach ($key in @('CCV_GATE_THREAD_A','CCV_GATE_THREAD_B','CCV_TEST_CODEX_HOME','CCV_DISABLE_ROLLOUTS')) {
        $null = $launch.Environment.Remove($key)
    }
    if ($WithoutRollouts) { $launch.Environment['CCV_DISABLE_ROLLOUTS'] = '1' }
    $process = [Diagnostics.Process]::Start($launch)
    $instance = @{ process=$process; run=$path; executable=$Executable; rolloutsDisabled=$WithoutRollouts }
    try {
        @{ pid=$process.Id; started=$process.StartTime.ToUniversalTime().Ticks; run=$path; executable=$Executable; rolloutsDisabled=$WithoutRollouts } |
            ConvertTo-Json -Compress | Set-Content -LiteralPath $record -Encoding utf8NoBOM
        $ready = Join-Path $path 'webview-ready.tmp'
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while (!$process.HasExited -and !(Test-Path -LiteralPath $ready) -and $clock.Elapsed.TotalSeconds -lt 18) { Start-Sleep -Milliseconds 90 }
        if ($process.HasExited -or !(Test-Path -LiteralPath $ready)) { throw 'Viewer 启动未就绪。' }
    } catch {
        $failure = $_
        if (!$process.HasExited) { Release-Instance $instance | Out-Null }
        elseif (Test-Path -LiteralPath $record -PathType Leaf) { [IO.File]::Delete($record) }
        throw $failure
    }
    $instance
}

$mutex = [Threading.Mutex]::new($false,'Local\CodexContextViewer.Daily.StartStop')
$held = $false
try {
    try { $held = $mutex.WaitOne(1500) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (!$held) { throw '另一个 Viewer 启动或退出操作正在进行。' }
    $session = Read-Instance
    $collection = if ($session) { Read-RunState $session 'viewer-collection-state.tmp' '^(starting|ready|paused|unavailable)$' }
    $follow = if ($session -and $Status) { Read-RunState $session 'viewer-follow-state.tmp' '^(waiting|following|paused|unavailable)$' }
    if ($collection) { $session.rolloutsDisabled = ($collection -ceq 'paused') }
    if ($Status) {
        if ($session) { [pscustomobject]@{ running=$true; pid=$session.process.Id; ready=(Test-Path -LiteralPath (Join-Path $session.run 'webview-ready.tmp')); run=$session.run; executable=$session.executable; rolloutsDisabled=$session.rolloutsDisabled; collectionState=$collection; followState=$follow } }
        else { [pscustomobject]@{ running=$false } }
        return
    }
    if ($Stop) {
        if (!$session) { 'Viewer 当前未运行。'; return }
        [pscustomobject]@{ running=$false; released=$true; result=(Release-Instance $session) }
        return
    }
    if ($session -and !$Restart) {
        if ($Build) { throw '请先退出正在运行的 Viewer，再重新构建。' }
        if ($disableRollouts -and !$session.rolloutsDisabled) { throw '运行中的 Viewer 未关闭 rollout 读取。请使用 -Restart -MetadataOnly。' }
        $show = Join-Path $session.run 'gate-show.tmp'
        Assert-ViewerDevPath $show
        [IO.File]::WriteAllText($show, 'show')
        [pscustomobject]@{ running=$true; existing=$true; pid=$session.process.Id; run=$session.run; rolloutsDisabled=$session.rolloutsDisabled }
        return
    }
    $selected = if ($BuildDirectory) { Resolve-Build $BuildDirectory }
        elseif (!$Build -and (Test-Path -LiteralPath $activeBuild -PathType Leaf)) { Resolve-Build ((Get-Content -Raw -LiteralPath $activeBuild).Trim()) }
    $launchExe = if ($selected) { Join-Path $selected 'ccv-host.exe' } else { $exe }
    if (!$selected -and ($Build -or !(Test-Path -LiteralPath $helper -PathType Leaf) -or !(Test-Path -LiteralPath $native -PathType Leaf))) {
        & (Join-Path $source 'identity\build.ps1') | Out-Host
    }
    if (!$selected -and ($Build -or !(Test-Path -LiteralPath $exe -PathType Leaf))) {
        & (Join-Path $source 'src-tauri\build.ps1') | Out-Host
    }
    $replaced = if ($session) { Release-Instance $session }
    try { $started = Start-Instance $launchExe $disableRollouts }
    catch {
        if (!$session -or (Read-Instance)) { throw }
        $initialFailure = $_.Exception.Message
        if ($disableRollouts -and !$session.rolloutsDisabled) { throw "Viewer 新版启动失败。上一版无法安全恢复为仅元数据模式。$initialFailure" }
        try { $restored = Start-Instance $session.executable $session.rolloutsDisabled }
        catch { throw "Viewer 新版启动失败，上一版重新启动也失败。$initialFailure $($_.Exception.Message)" }
        throw "Viewer 新版启动失败，上一版已恢复，PID $($restored.process.Id)。$initialFailure"
    }
    if ($BuildDirectory) { [IO.File]::WriteAllText($activeBuild, $selected) }
    [pscustomobject]@{ running=$true; existing=$false; pid=$started.process.Id; run=$started.run; executable=$launchExe; replacedResult=$replaced; rolloutsDisabled=$started.rolloutsDisabled }
}
finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
