#Requires -Version 7.0
[CmdletBinding()]
param([switch]$KeepRunning,[string]$BuildDirectory,[switch]$MetadataOnly)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$source = $ccvSourceRoot
$runtime = $ccvRunRoot
$stamp = Get-Date -Format 'yyyyMMdd_HHmmssfff'
$base = Join-Path $runtime 'Core'
$attempt = Join-Path $base $stamp
$screens = Join-Path $attempt 'screenshots'
$bundleParent = Join-Path $runtime 'daily/builds'
$bundle = if($BuildDirectory){[IO.Path]::GetFullPath($BuildDirectory)}else{Join-Path $bundleParent $stamp}
if($BuildDirectory -and ((Split-Path -LiteralPath $bundle) -ine $bundleParent -or (Split-Path -Leaf $bundle) -cnotmatch '^\d{8}_\d{9}$')){
    throw 'Core accepts only a staged Viewer build directory.'
}
. (Join-Path $PSScriptRoot 'viewer-build-evidence.ps1')
. (Join-Path $source 'tests/fixtures/New-RolloutFixture.ps1')
foreach ($path in @($attempt,$screens,$bundle)) { Assert-ViewerDevPath $path }
if ($KeepRunning) {
    if(!$BuildDirectory){
        if (Test-Path -LiteralPath $bundle) { throw '构建目录已存在。' }
        [IO.Directory]::CreateDirectory($bundle) | Out-Null
    }
}
if (Test-Path -LiteralPath $attempt) { throw '验收目录已存在。' }
[IO.Directory]::CreateDirectory($screens) | Out-Null
$fixture = New-ViewerRolloutFixture $attempt
$stages = [ordered]@{}
$report = [ordered]@{ suite='Core'; sampledAt=[DateTimeOffset]::Now.ToString('o'); status='incomplete'; stages=$stages }

function Stage([string]$Name, [scriptblock]$Run) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $log = Join-Path $attempt "$Name.log"
    $output = [Collections.Generic.List[string]]::new()
    try {
        & $Run 2>&1 | ForEach-Object { $output.Add([string]$_) }
        $status = 'passed'
    } catch {
        $output.Add($_.Exception.Message)
        $status = 'failed'
    }
    Set-Content -LiteralPath $log -Value $output -Encoding utf8NoBOM
    $stages[$Name] = [ordered]@{ status=$status; elapsedMs=$clock.ElapsedMilliseconds; log=$log }
}

Stage 'collector-readonly' { & (Join-Path $source 'collectors/verify.ps1') -Offline }
Stage 'synthetic-rollouts-exact' { & (Join-Path $source 'collectors/verify.ps1') -Offline -FixtureRoot $fixture.Root -SyntheticReferences $fixture.References }
Stage 'frontend-models' {
    foreach ($file in @('surfaces-model.mjs','panel-model.mjs')) {
        & node (Join-Path $source "tests/core/$file")
        if ($LASTEXITCODE) { throw "Failed $file" }
    }
}
Stage 'native-unit' { & (Join-Path $source 'src-tauri/build.ps1') -Offline -Test -Staged:($KeepRunning -or [bool]$BuildDirectory) }
Stage 'rendered-interactions' {
    $browser = Get-ViewerDevBrowser
    $saved = Use-ViewerDevEnvironment @{ TEMP=$attempt; TMP=$attempt }
    try {
        $json = & node (Join-Path $source 'tests/core/render.mjs') $screens $browser.Playwright $browser.Edge
        if ($LASTEXITCODE) { throw ($json -join [Environment]::NewLine) }
        $report.render = ($json -join [Environment]::NewLine) | ConvertFrom-Json -AsHashtable
        $json
    } finally { Restore-ViewerDevEnvironment $saved }
}
Stage 'identity-build' {
    $built = if ($BuildDirectory) { Join-Path $bundle 'ContextViewer.Identity.exe' }
        elseif ($KeepRunning) { & (Join-Path $source 'identity/build.ps1') -OutputDirectory $bundle }
        else { & (Join-Path $source 'identity/build.ps1') }
    & ($built.FullName ?? [string]$built) --self-test
    if ($LASTEXITCODE) { throw 'Identity helper self-test failed.' }
}
Stage 'native-build' {
    if(!$BuildDirectory){ & (Join-Path $source 'src-tauri/build.ps1') -Offline -Staged:$KeepRunning }
    if ($BuildDirectory -or $KeepRunning) {
        $exe = Join-Path $runtime 'daily-target/debug/ccv-host.exe'
        $deployed = Join-Path $bundle 'ccv-host.exe'
        if($BuildDirectory){
            $report.build=Confirm-ViewerBuildEvidence $bundle $source
            $report.build|ConvertTo-Json
        } else { Copy-Item -LiteralPath $exe -Destination $deployed }
        $report.executableSha256=(Get-FileHash -LiteralPath $deployed).Hash
    }
}
if ($KeepRunning -and $stages.Count -ge 6 -and !@($stages.Values | Where-Object status -NE 'passed').Count -and $report.render.passed) {
    Stage 'daily-restart-live' {
        $startup = Join-Path $PSScriptRoot 'start-viewer.ps1'
        $viewer = Join-Path $bundle 'ccv-host.exe'
        $previous = & $startup -Status
        $prior = Use-ViewerDevEnvironment @{ CCV_DISABLE_ROLLOUTS='1'; CCV_TEST_CODEX_HOME=$null }
        try { $available = @(((& $viewer --list) -join [Environment]::NewLine | ConvertFrom-Json).windows) }
        finally { Restore-ViewerDevEnvironment $prior }
        $session = & $startup -Restart -BuildDirectory $bundle -MetadataOnly:$MetadataOnly
        $status = & $startup -Status
        if (!$session.running -or !$status.ready -or $session.pid -ne $status.pid -or $status.executable -ine $viewer -or ($previous.running -and $session.pid -eq $previous.pid)) { throw '新版日常实例未就绪。' }
        $released = $null
        if ($previous.running) {
            $released = Get-Content -Raw -LiteralPath $session.replacedResult | ConvertFrom-Json
            if (!$released.watchReleased -or !$released.supervisor.webviewAndTemporaryDirectoriesRemoved -or $released.supervisor.remainingJobProcesses -ne 0) { throw '旧版本的窗口监听、临时目录或进程未全部回收。' }
        }
        $repeat = & $startup -MetadataOnly:$MetadataOnly
        if (!$repeat.existing -or $repeat.pid -ne $session.pid) { throw '重复启动未复用新版日常实例。' }
        $ready = Get-Content -LiteralPath (Join-Path $status.run 'webview-ready.tmp') -Raw
        $report.daily = @{ instanceReused=$true; running=$true; ready=$true; pid=$session.pid; previousPid=$previous.pid; replacedResult=$session.replacedResult; previousRemainingProcesses=$released.supervisor.remainingJobProcesses; executable=$viewer; run=$status.run; visibleStoreWindowCount=@($available | Where-Object state -EQ 'visible').Count; rolloutsDisabled=$status.rolloutsDisabled }
        if ($ready.Trim() -ne 'ready') { throw 'WebView 初始化标记无效。' }
        $report.daily | ConvertTo-Json
    }
} elseif (!$KeepRunning -and $stages['native-build'].status -eq 'passed' -and $stages['identity-build'].status -eq 'passed') {
    Stage 'isolated-shell-lifecycle' {
        $startup = Join-Path $PSScriptRoot 'start-viewer.ps1'
        $viewer = if ($BuildDirectory) { Join-Path $bundle 'ccv-host.exe' } else { Join-Path $runtime 'm1-target/debug/ccv-host.exe' }
        $before = & $startup -Status
        $isolated = Join-Path $attempt 'shell-lifecycle'
        $start = [Diagnostics.ProcessStartInfo]::new($viewer)
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        foreach ($arg in @('--standalone','--run-root',$isolated,'--deadline-ms','6500')) { $start.ArgumentList.Add($arg) }
        $paths=Get-ViewerDevEnvironment
        foreach ($key in $paths.Keys) { $start.Environment[$key]=$paths[$key] }
        $start.Environment['TEMP']=$attempt; $start.Environment['TMP']=$attempt
        $start.Environment['CCV_DISABLE_ROLLOUTS']='1'
        $null=$start.Environment.Remove('CCV_TEST_CODEX_HOME')
        $process = [Diagnostics.Process]::Start($start)
        try {
            $stdout=$process.StandardOutput.ReadToEndAsync(); $stderr=$process.StandardError.ReadToEndAsync()
            if (!$process.WaitForExit(23000)) { throw 'The isolated shell did not exit in time.' }
            $stdout.GetAwaiter().GetResult(); $stderr.GetAwaiter().GetResult()
            if ($process.ExitCode) { throw 'The isolated shell lifecycle failed.' }
        } finally {
            if (!$process.HasExited) { $process.Kill($true); $process.WaitForExit() }
            $process.Dispose()
        }
        $result = Join-Path $isolated 'result.json'
        $exit = Get-Content -Raw -LiteralPath $result | ConvertFrom-Json
        if ($exit.mode -cne 'standalone' -or !$exit.watchReleased -or !$exit.supervisor.webviewReadyMarker -or !$exit.supervisor.webviewAndTemporaryDirectoriesRemoved -or $exit.supervisor.remainingJobProcesses -ne 0) {
            throw 'The isolated shell did not reach readiness and fully release its resources.'
        }
        $after = & $startup -Status
        if ($before.running -ne $after.running -or $before.pid -ne $after.pid -or $before.executable -ine $after.executable) {
            throw 'The isolated fixture changed the running Viewer.'
        }
        $report.shell = @{ released=$true; result=$result; ready=$true; remainingProcesses=0; existingDailyUnchanged=$true }
        $report.shell | ConvertTo-Json
    }
}
$dailyPassed = if ($KeepRunning) { $report.daily.running -and $report.daily.ready } else { $report.shell.released }
$report.status = if ($stages.Count -ge 7 -and !@($stages.Values | Where-Object status -NE 'passed').Count -and $report.render.passed -and $dailyPassed) { 'passed' } else { 'failed' }
$file = Join-Path $attempt 'Core.json'
$report | ConvertTo-Json -Depth 22 | Set-Content -LiteralPath $file -Encoding utf8NoBOM
$file
if ($report.status -ne 'passed') { throw "Core 未通过。证据见 $file" }
