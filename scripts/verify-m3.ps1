#Requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Workbench','HostIntegration')][string]$Suite,[string]$BuildDirectory)

$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$source=$ccvSourceRoot
$runtime=$ccvRunRoot
. (Join-Path $PSScriptRoot 'viewer-build-evidence.ps1')
. (Join-Path $source 'tests/fixtures/New-RolloutFixture.ps1')
$stamp=Get-Date -Format 'yyyyMMdd_HHmmssfff'
$folder=Join-Path (Join-Path $runtime $Suite) $stamp
$screens=Join-Path $folder 'screenshots'
$mainBuilds=Join-Path $runtime 'daily\builds'

Assert-ViewerDevPath $folder
Assert-ViewerDevPath $mainBuilds
if(Test-Path -LiteralPath $folder){throw 'The M3 evidence directory already exists.'}
[IO.Directory]::CreateDirectory($screens)|Out-Null
$stages=[ordered]@{}
$report=[ordered]@{suite=$Suite;status='incomplete';sampledAt=[DateTimeOffset]::Now.ToString('o');stages=$stages}

function Stage([string]$Name,[scriptblock]$Run) {
    $started=[Diagnostics.Stopwatch]::StartNew()
    $log=Join-Path $folder "$Name.log"
    $output=[Collections.Generic.List[string]]::new()
    try { & $Run 2>&1 | ForEach-Object {$output.Add([string]$_)}; $status='passed' }
    catch { $output.Add($_.Exception.Message); $status='failed' }
    Set-Content -LiteralPath $log -Value $output -Encoding utf8NoBOM
    $stages[$Name]=[ordered]@{status=$status;elapsedMs=$started.ElapsedMilliseconds;log=$log}
}

function Renderer([string]$Entry,[switch]$Compact,[string]$DashboardAddress) {
    $browser=Get-ViewerDevBrowser
    $edge=$browser.Edge
    $module=$browser.Playwright
    $prior = Use-ViewerDevEnvironment @{ TEMP=$folder; TMP=$folder }
    try {
        $argsForRenderer=if($Compact){@($module,$edge)}elseif($DashboardAddress){@($DashboardAddress,$module,$edge)}else{@($screens,$module,$edge)}
        $json=& node (Join-Path $source $Entry) @argsForRenderer
        if($LASTEXITCODE){throw ($json -join [Environment]::NewLine)}
        $value=($json -join [Environment]::NewLine)|ConvertFrom-Json -AsHashtable
        if(!$value.passed){throw 'The renderer checks did not pass.'}
        return $value
    } finally { Restore-ViewerDevEnvironment $prior }
}

if($BuildDirectory){
    $bundle=[IO.Path]::GetFullPath($BuildDirectory)
    if((Split-Path -LiteralPath $bundle) -ine $mainBuilds -or (Split-Path -Leaf $bundle) -cnotmatch '^\d{8}_\d{9}$'){throw 'Expected a versioned Viewer build directory.'}
} else { $bundle=Join-Path $mainBuilds $stamp }
Assert-ViewerDevPath $bundle
$exe=Join-Path $bundle 'ccv-host.exe'
$helper=Join-Path $bundle 'ContextViewer.Identity.exe'
$native=Join-Path $bundle 'ContextViewer.Identity.Native.dll'
Stage 'production-build' {
    if(!$BuildDirectory){
        $before=Get-ViewerSourceSha $source
        [IO.Directory]::CreateDirectory($bundle)|Out-Null
        & (Join-Path $source 'identity/build.ps1') -OutputDirectory $bundle
        & (Join-Path $source 'src-tauri/build.ps1') -Offline -Staged
        Copy-Item -LiteralPath (Join-Path $runtime 'daily-target/debug/ccv-host.exe') -Destination $exe
        $checked=Get-ViewerBuildEvidence $bundle $source
        if($before -cne $checked.sourceSha256){throw 'Viewer source changed during the production build.'}
        $checked|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $bundle 'viewer-build-evidence.json') -Encoding utf8NoBOM
    }
    foreach($file in @($exe,$helper,$native)) { Assert-ViewerDevPath $file; if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw 'Missing staged production asset.'} }
    $report.build=Confirm-ViewerBuildEvidence $bundle $source
    $report.build | ConvertTo-Json
}

if($Suite -eq 'Workbench'){
    $fixture=New-ViewerRolloutFixture $folder
    Stage 'rollout-and-analytics-model' { & (Join-Path $source 'collectors/verify.ps1') -Offline }
    Stage 'synthetic-exact-pair' { & (Join-Path $source 'collectors/verify.ps1') -Offline -FixtureRoot $fixture.Root -SyntheticReferences $fixture.References }
    Stage 'workbench-production-render' { $report.workbench=Renderer 'tests/workbench/render.mjs'; $report.workbench|ConvertTo-Json -Depth 15 }
    Stage 'analytics-production-render' { $report.analytics=Renderer 'tests/workbench/analytics-render.mjs'; $report.analytics|ConvertTo-Json -Depth 15 }
    Stage 'release-settings-production-render' { $report.settings=Renderer 'tests/release/settings-render.mjs'; $report.settings|ConvertTo-Json -Depth 15 }
    if($stages['production-build'].status -eq 'passed'){
        Stage 'cli-profile-history-monitor' {
            $profile=Join-Path (Join-Path $runtime 'cli') "workbench-$stamp"
            Assert-ViewerDevPath $profile
            [IO.Directory]::CreateDirectory($profile)|Out-Null
            $config=Join-Path $profile 'config.toml'
            $original="[tui]`nstatus_line = [`"project-name`"]`nshow_tooltips = false`n"
            Set-Content -LiteralPath $config -Value $original -NoNewline -Encoding utf8NoBOM
            $initial=Get-FileHash -LiteralPath $config
            $prior=Use-ViewerDevEnvironment @{ CCV_TEST_CODEX_HOME=$fixture.Root; CCV_DISABLE_ROLLOUTS=$null }
            try {
                $output=& $exe --m3-cli install-cli --profile $profile --json
                if($LASTEXITCODE -or !(($output -join "`n"|ConvertFrom-Json).installed)){throw 'CLI status line was not installed in the isolated profile.'}
                $values=Get-Content -LiteralPath $config -Raw
                if($values -notmatch 'context-remaining' -or $values -notmatch 'show_tooltips = false'){throw 'Isolated status line merge lost unrelated configuration.'}
                $status=& $exe --m3-cli status-cli --profile $profile --json | ConvertFrom-Json
                if($LASTEXITCODE -or !$status.installed -or $status.modifiedOutside){throw 'CLI status line status is incorrect.'}
                $null=& $exe --m3-cli restore-cli --profile $profile --json
                if($LASTEXITCODE -or (Get-FileHash -LiteralPath $config).Hash -cne $initial.Hash){throw 'CLI status line restoration did not match the original bytes.'}
                $usage=& $exe --m3-cli usage --period week --source desktop --json | ConvertFrom-Json
                if($LASTEXITCODE -or $usage.period -cne 'week' -or $usage.source -cne 'rollout' -or $usage.timezone -cne 'UTC' -or $usage.totals.requests -ne 2){throw 'CLI usage did not return both fixture requests.'}
                $scope=$fixture.References -join ','
                $monitor=& $exe --m3-cli monitor --thread $scope --once --json | ConvertFrom-Json
                if($LASTEXITCODE -or @($monitor.sessions).Count -ne $fixture.References.Count){throw 'CLI exact multi-session monitor did not return both fixture references.'}
                $line=& $exe --m3-cli statusline --thread $fixture.References[0] --json | ConvertFrom-Json
                if($LASTEXITCODE -or $line.contextWindow -ne 16384){throw 'CLI status line did not observe the fixture rollout.'}
                $monitorRows=@($monitor.sessions).Count
            } finally { Restore-ViewerDevEnvironment $prior }
            $report.cli=@{isolatedProfileRestored=$true;usageCoverage=$usage.coverage;usageRequests=$usage.totals.requests;exactMonitorCount=$monitorRows;rollouts='synthetic'}
            $report.cli | ConvertTo-Json
        }
        Stage 'cli-loopback-dashboard' {
            $dashboardFixture=New-ViewerRolloutFixture $folder -Dashboard
            $spawn=[Diagnostics.ProcessStartInfo]::new($exe)
            $spawn.RedirectStandardOutput=$true; $spawn.RedirectStandardError=$true; $spawn.UseShellExecute=$false; $spawn.CreateNoWindow=$true
            foreach($arg in @('--m3-cli','dashboard','--port','0','--no-open')){$spawn.ArgumentList.Add($arg)}
            $spawn.Environment['TEMP']=$folder;$spawn.Environment['TMP']=$folder
            $paths=Get-ViewerDevEnvironment
            foreach($key in $paths.Keys){$spawn.Environment[$key]=$paths[$key]}
            $spawn.Environment['CCV_TEST_CODEX_HOME']=$dashboardFixture.Root
            $null=$spawn.Environment.Remove('CCV_DISABLE_ROLLOUTS')
            $process=[Diagnostics.Process]::Start($spawn)
            try {
                $wait=$process.StandardOutput.ReadLineAsync()
                if(!$wait.Wait(10000) -or !$wait.Result){throw 'Loopback dashboard did not open its listener.'}
                $ready=$wait.Result|ConvertFrom-Json
                $uri=[Uri]$ready.url
                if($uri.Host -cne '127.0.0.1' -or $uri.Scheme -cne 'http' -or $ready.listen -cne '127.0.0.1'){throw 'Unexpected listener scope.'}
                $page=Invoke-WebRequest -Uri $uri -NoProxy -TimeoutSec 10
                $feed=Invoke-RestMethod -Uri ($ready.url+'api') -NoProxy -TimeoutSec 10
                $outside=Invoke-WebRequest -Uri ("http://127.0.0.1:$($uri.Port)/api") -NoProxy -SkipHttpErrorCheck -TimeoutSec 10
                if($page.Content -notmatch '本机用量看板' -or $feed.source -cne 'rollout' -or $outside.StatusCode -ne 404){throw 'Loopback capability or read-only page contract failed.'}
                $rendered=Renderer 'tests/workbench/loopback-render.mjs' -DashboardAddress $ready.url
                $report.loopback=@{index=200;data=200;withoutCapability=404;bind='127.0.0.1';source=$feed.source;rendered=$rendered.passed}
                $report.loopback|ConvertTo-Json
            } finally {
                if(!$process.HasExited){$process.Kill();$process.WaitForExit()}
                $process.Dispose()
            }
        }
    }
} elseif($stages['production-build'].status -eq 'passed'){
    Stage 'route-b-rendered-transitions' { $report.renderer=Renderer 'tests/hostintegration/compact.mjs' -Compact; $report.renderer|ConvertTo-Json -Depth 15 }
    Stage 'owned-native-integration' {
        $run=Join-Path $folder 'owned-native'
        $start=[Diagnostics.ProcessStartInfo]::new($exe)
        $start.UseShellExecute=$false; $start.CreateNoWindow=$true
        $start.RedirectStandardOutput=$true; $start.RedirectStandardError=$true
        foreach($arg in @('--fixture','--run-root',$run,'--deadline-ms','45000')){$start.ArgumentList.Add($arg)}
        $start.Environment['TEMP']=$folder;$start.Environment['TMP']=$folder
        $paths=Get-ViewerDevEnvironment
        foreach($key in $paths.Keys){$start.Environment[$key]=$paths[$key]}
        $start.Environment['CCV_DISABLE_ROLLOUTS']='1'
        $null=$start.Environment.Remove('CCV_TEST_CODEX_HOME')
        $start.Environment['CCV_M3_INTEGRATION']='1'
        $owned=[Diagnostics.Process]::Start($start)
        try {
            $stdout=$owned.StandardOutput.ReadToEndAsync();$stderr=$owned.StandardError.ReadToEndAsync()
            if(!$owned.WaitForExit(55000)){throw 'Owned M3 fixture did not finish in its verified lifetime.'}
            $stdout.GetAwaiter().GetResult();$stderr.GetAwaiter().GetResult()
            if($owned.ExitCode -ne 0){throw 'Owned M3 native integration failed.'}
        } finally {
            if(!$owned.HasExited){$owned.Kill($true);$owned.WaitForExit()}
            $owned.Dispose()
        }
        $result=Get-Content -LiteralPath (Join-Path $run 'result.json') -Raw | ConvertFrom-Json -AsHashtable
        $report.native=@{path=(Join-Path $run 'result.json');cases=$result.fixture;remainingJobProcesses=$result.supervisor.remainingJobProcesses;watchReleased=$result.watchReleased}
        if(@($result.fixture).Count -lt 9 -or @($result.fixture|Where-Object { $_.pass -ne $true }).Count -or !$result.watchReleased -or $result.supervisor.remainingJobProcesses -ne 0){throw 'Owned native workbench cases or release failed.'}
        $report.native|ConvertTo-Json -Depth 15
    }
}

$minimum=if($Suite -eq 'Workbench'){6}else{3}
$report.status=if($stages.Count -ge $minimum -and !@($stages.Values|Where-Object status -ne 'passed').Count){'passed'}else{'failed'}
$file=Join-Path $folder "$Suite.json"
$report|ConvertTo-Json -Depth 28|Set-Content -LiteralPath $file -Encoding utf8NoBOM
$file
if($report.status -ne 'passed'){throw "$Suite 未通过。证据见 $file"}
