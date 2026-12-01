#Requires -Version 5.1
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Spec)

$ErrorActionPreference = 'Stop'
$specification = Get-Content -LiteralPath $Spec -Raw -Encoding UTF8 | ConvertFrom-Json
$root = $specification.installRoot
$install = Join-Path $specification.priorRoot 'Install.ps1'
$statusScript = Join-Path $root 'Status.ps1'
$startScript = Join-Path $root 'Start.ps1'
$stopScript = Join-Path $root 'Stop.ps1'
$updateScript = Join-Path $root 'Update.ps1'
$rollbackScript = Join-Path $root 'Rollback.ps1'
$uninstallScript = Join-Path $specification.payload 'Uninstall.ps1'
. (Join-Path $specification.payload 'Viewer-Lifecycle.ps1')
$stages = [ordered]@{}
$report = [ordered]@{ status = 'incomplete'; shellVersion = $PSVersionTable.PSVersion.ToString(); stages = $stages }

function Require-ViewerTest([bool]$Condition, [string]$Message) { if (!$Condition) { throw $Message } }

function Assert-ViewerReleased([string]$Path) {
    $result = Read-ViewerJson $Path
    $supervisor = $result.supervisor
    if ($result.mode -cne 'standalone' -or !$result.watchReleased -or !$supervisor.webviewReadyMarker -or !$supervisor.dedicatedWebViewUserDataObserved -or
        !$supervisor.webviewAndTemporaryDirectoriesRemoved -or $null -eq $supervisor.remainingJobProcesses -or $supervisor.remainingJobProcesses -ne 0) {
        throw 'Viewer WebView worker and owned job did not release completely.'
    }
    $supervisor
}

function Run-ViewerStep([string]$Name, [scriptblock]$Action) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    try { $stages[$Name] = @{ status = 'passed'; evidence = (& $Action); elapsedMs = $clock.ElapsedMilliseconds } }
    catch {
        $stages[$Name] = @{ status = 'failed'; error = $_.Exception.Message; elapsedMs = $clock.ElapsedMilliseconds }
        throw
    }
}

$dataFile = Join-Path $root 'data\test-preferences.json'
$badDigest = '0' * 64
try {
    Run-ViewerStep 'install-and-real-webview-ready' {
        $installed = & $install -InstallRoot $root -RuntimeMode Standalone -Yes -NoStart
        Require-ViewerTest ($installed.installed -and !$installed.running -and !$installed.ready) 'Install -NoStart did not stay idle.'
        $started = & $startScript
        $repeat = & $startScript
        $status = & $statusScript
        Require-ViewerTest ($started.running -and $started.ready -and $started.pid -eq $repeat.pid -and $status.pid -eq $started.pid -and $status.controlProbe -ceq 'prior-version') 'Background start did not become ready or dispatch to the installed version.'
        [IO.File]::WriteAllText($dataFile, '{"fixture":"keep-exactly"}')
        @{ active = $status.active; pid = $status.pid; ready = $status.ready; repeatedStartReusesProcess = $true }
    }

    Run-ViewerStep 'update-discovery-and-mismatch-preserve-instance' {
        $before = & $statusScript
        $hashFailure = try { & $updateScript -Archive $specification.archive -Sha256 $badDigest -CheckOnly; $false } catch { $_.Exception.Message -match 'archive verification failed' }
        $channelFailure = try { & $updateScript -Archive $specification.previewArchive -Sha256 $specification.previewHash -CheckOnly; $false } catch { $_.Exception.Message -match 'does not match the selected' }
        $hasError = @($hashFailure).Count -eq 1 -and $hashFailure -eq $true -and @($channelFailure).Count -eq 1 -and $channelFailure -eq $true
        Require-ViewerTest $hasError 'A mismatched SHA256 or release channel was accepted.'
        $errorCheck = Read-ViewerJson (Join-Path $root 'data\update-available.json')
        Require-ViewerTest ($errorCheck.status -ceq 'unavailable' -and !$errorCheck.available -and $errorCheck.channel -ceq 'stable' -and $errorCheck.checkedAt) 'Unavailable check did not report the real channel and check time.'
        $check = & $updateScript -Archive $specification.archive -Sha256 $specification.sha256 -CheckOnly -Remember
        $immediate = Read-ViewerJson (Join-Path $root 'data\update-available.json')
        $after = & $startScript
        $observed = Read-ViewerJson (Join-Path $root 'data\update-available.json')
        Require-ViewerTest ($check.available -and !$check.applied -and $immediate.available -and $observed.available -and $observed.status -ceq 'checked' -and $after.pid -eq $before.pid -and $after.active -ceq $before.active) 'Check-only or startup discovery altered the running version or did not persist status.'
        @{ sha256MismatchRejected = $true; channelMismatchRejected = $true; mismatchSummary = $errorCheck; checkOnlySummary = $immediate; startupCheck = $observed; confirmationRequired = $true; retainedPid = $after.pid }
    }

    Run-ViewerStep 'confirmed-update-and-data-retention' {
        $before = & $statusScript
        $updated = & $updateScript -Archive $specification.archive -Sha256 $specification.sha256 -Yes
        $status = & $statusScript
        Require-ViewerTest ($status.running -and $status.ready -and $status.pid -ne $before.pid -and $status.active -ceq $specification.headId -and $status.previous -ceq $before.active -and !$status.controlProbe) 'Confirmed upgrade did not switch the binary and versioned controls.'
        Require-ViewerTest ((Get-FileHash -LiteralPath $status.executable).Hash -ceq $specification.executableSha256) 'Running executable differs from the sealed final build.'
        Require-ViewerTest ([IO.File]::ReadAllText($dataFile) -ceq '{"fixture":"keep-exactly"}') 'Upgrade changed the Viewer data.'
        $help = & (Join-Path $root 'ViewerCLI.ps1') --help
        Require-ViewerTest ($LASTEXITCODE -eq 0 -and ($help -join "`n") -match 'install-cli') 'Installed Viewer CLI help was unavailable.'
        @{ active = $status.active; previous = $status.previous; oldRelease = (Assert-ViewerReleased $updated.replacedResult); dataPreserved = $true; executableSha256 = (Get-FileHash -LiteralPath $status.executable).Hash; cliHelpPassed = $true }
    }

    Run-ViewerStep 'activation-failure-restarts-previous-viewer' {
        $before = & $statusScript
        $failure = $null
        try { & $updateScript -Archive $specification.failureArchive -Sha256 $specification.failureHash -Yes | Out-Null }
        catch { $failure = $_.Exception.Message }
        $status = & $statusScript
        Require-ViewerTest ($failure -match 'previous Viewer was restarted' -and $status.running -and $status.ready -and $status.active -ceq $before.active -and $status.pid -ne $before.pid) 'Failed activation did not return to the prior running version.'
        Require-ViewerTest ([IO.File]::ReadAllText($dataFile) -ceq '{"fixture":"keep-exactly"}') 'Failed upgrade changed the Viewer data.'
        $badExe = Join-Path $root "versions\$($specification.failureId)\ccv-host.exe"
        $residual = @(Get-Process -Name 'ccv-host' -ErrorAction SilentlyContinue | Where-Object Path -EQ $badExe)
        Require-ViewerTest ($residual.Count -eq 0) 'A failed candidate process is still running.'
        @{ restored = $status.active; pid = $status.pid; retired = (Assert-ViewerReleased (Join-Path $before.run 'result.json')); dataPreserved = $true; candidateProcesses = $residual.Count }
    }

    Run-ViewerStep 'explicit-rollback-stop-and-restart' {
        $before = & $statusScript
        $rollback = & $rollbackScript -Yes
        Require-ViewerTest ($rollback.running -and $rollback.ready -and $rollback.active -ceq $before.previous -and $rollback.previous -ceq $before.active) 'Explicit rollback did not restore the previous entry.'
        $stopped = & $stopScript
        $status = & $statusScript
        $released = Assert-ViewerReleased $stopped.result
        $restarted = & $startScript
        Require-ViewerTest (!$status.running -and !$status.ready -and $status.controlProbe -ceq 'prior-version' -and $restarted.running -and $restarted.ready -and $restarted.pid -ne $rollback.pid) 'Rollback did not restore the previous controls or restart cleanly.'
        Require-ViewerTest ([IO.File]::ReadAllText($dataFile) -ceq '{"fixture":"keep-exactly"}') 'Rollback changed the Viewer data.'
        @{ active = $restarted.active; rollbackRelease = (Assert-ViewerReleased $rollback.replacedResult); stopRelease = $released; restarted = $true }
    }

    Run-ViewerStep 'uninstall-twice-and-reinstall-retains-data' {
        $removed = & (Join-Path $root 'Uninstall.ps1') -Yes
        $repeated = & $uninstallScript -InstallRoot $root -Yes
        Require-ViewerTest ($removed.removed -and $removed.dataPreserved -and !$repeated.removed -and $repeated.dataPreserved) 'First or repeated uninstall returned an unexpected result.'
        $reinstalled = & (Join-Path $specification.payload 'Install.ps1') -InstallRoot $root -RuntimeMode Standalone -Yes -NoStart
        $final = & $uninstallScript -InstallRoot $root -Yes
        Require-ViewerTest ($reinstalled.installed -and !$reinstalled.running -and $reinstalled.active -ceq $specification.headId -and $final.removed) 'Reinstallation on retained data did not activate the expected package.'
        Require-ViewerTest ([IO.File]::ReadAllText($dataFile) -ceq '{"fixture":"keep-exactly"}') 'Uninstall or reinstall changed the Viewer data.'
        Require-ViewerTest (!(Test-Path -LiteralPath (Join-Path $root 'versions'))) 'Program files survived uninstall.'
        Require-ViewerTest (!(Test-Path -LiteralPath (Join-Path $root 'data\daily\runs'))) 'Viewer run files survived uninstall.'
        $remaining = @(Get-Process -Name 'ccv-host' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) })
        Require-ViewerTest ($remaining.Count -eq 0) 'Owned Viewer processes survived uninstall.'
        @{ dataPreserved = $true; idempotent = $true; reinstallPassed = $true; remainingOwnedProcesses = $remaining.Count }
    }
    $report.status = 'passed'
} catch {
    $report.status = 'failed'
    $report.error = $_.Exception.Message
    $report.failureLocation = $_.InvocationInfo.PositionMessage
} finally {
    if ((Test-Path -LiteralPath $stopScript) -and (Get-ViewerRun $root)) {
        try { & $stopScript | Out-Null }
        catch { $report.cleanupError = $_.Exception.Message; $report.status = 'failed' }
    }
    Write-ViewerJson $specification.result $report
}
if ($report.status -ne 'passed') { exit 1 }
