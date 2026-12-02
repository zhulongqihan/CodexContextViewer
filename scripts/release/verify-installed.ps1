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

function Invoke-ViewerFixtureCmd([string]$Path, [string]$Options) {
    $stdout = $Path + '.stdout.txt'
    $stderr = $Path + '.stderr.txt'
    $command = '""' + $Path + '" ' + $Options + '"'
    $launch = Start-Process -FilePath $env:ComSpec -ArgumentList '/d','/c',$command -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    try {
        $null = $launch.Handle
        if (!$launch.WaitForExit(10000)) { $launch.Kill(); throw ('Command blocked: ' + (Split-Path -Leaf $Path)) }
        Require-ViewerTest ($launch.ExitCode -eq 0) ((Split-Path -Leaf $Path) + ' failed: ' + [IO.File]::ReadAllText($stderr))
        [IO.File]::ReadAllText($stdout)
    } finally { $launch.Dispose() }
}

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
    Run-ViewerStep 'missing-webview-blocks-install-before-writes' {
        $missingRoot = Join-Path (Split-Path -LiteralPath $root) 'missing webview'
        function Get-ItemProperty {
            param([string]$LiteralPath, [string]$Name)
            if ($Name -eq 'pv' -and $LiteralPath -like '*\EdgeUpdate\Clients\*') { return }
            Microsoft.PowerShell.Management\Get-ItemProperty @PSBoundParameters
        }
        $failure = try {
            & (Join-Path $specification.payload 'Install.ps1') -InstallRoot $missingRoot -Yes -NoStart | Out-Null
            $null
        } catch { $_.Exception.Message }
        Require-ViewerTest ($failure -match 'WebView2' -and !(Test-Path -LiteralPath $missingRoot)) 'Missing WebView2 did not stop the install before writing files.'
        @{ prerequisiteRejected = $true; installRootCreated = $false }
    }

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
        function Read-Host([string]$Prompt) { Write-Host "fixture-declined: $Prompt"; 'n' }
        $hashFailure = try { & $updateScript -Archive $specification.archive -Sha256 $badDigest -CheckOnly; $false } catch { $_.Exception.Message -match 'archive verification failed' }
        $channelFailure = try { & $updateScript -Archive $specification.previewArchive -Sha256 $specification.previewHash -CheckOnly; $false } catch { $_.Exception.Message -match 'does not match the selected' }
        $hasError = @($hashFailure).Count -eq 1 -and $hashFailure -eq $true -and @($channelFailure).Count -eq 1 -and $channelFailure -eq $true
        Require-ViewerTest $hasError 'A mismatched SHA256 or release channel was accepted.'
        $errorCheck = Read-ViewerJson (Join-Path $root 'data\update-available.json')
        Require-ViewerTest ($errorCheck.status -ceq 'unavailable' -and !$errorCheck.available -and $errorCheck.channel -ceq 'stable' -and $errorCheck.checkedAt) 'Unavailable check did not report the real channel and check time.'
        $check = & $updateScript -Archive $specification.archive -Sha256 $specification.sha256 -CheckOnly -Remember
        $immediate = Read-ViewerJson (Join-Path $root 'data\update-available.json')
        $declined = (& $updateScript -Archive $specification.archive -Sha256 $specification.sha256 6>&1 | Out-String)
        $comparison = "$($check.installed) $([char]0x2192)"
        $comparisonIndex = $declined.IndexOf($comparison, [StringComparison]::Ordinal)
        $confirmationIndex = $declined.IndexOf('fixture-declined:', [StringComparison]::Ordinal)
        Require-ViewerTest ($comparisonIndex -ge 0 -and $confirmationIndex -gt $comparisonIndex -and $declined.Contains($check.candidate)) 'The verified old and new versions were not shown before update confirmation.'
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

    Run-ViewerStep 'status-and-noninteractive-entry-points' {
        function Read-Host { throw 'An unattended Viewer entry point unexpectedly prompted for input.' }
        $status = & $statusScript
        $human = (& $statusScript -Human 6>&1 | Out-String)
        Require-ViewerTest ($status.version -and $status.follow -ceq 'not-applicable' -and $human.Contains($status.version) -and $human.Contains([string]$status.pid)) 'Status did not distinguish structured and human output.'
        $updateHelp = (& $updateScript 6>&1 | Out-String)
        Require-ViewerTest ($updateHelp -match 'SHA256SUMS\.txt' -and $updateHelp -match '-CheckOnly') 'Invoking Update without arguments did not show usable instructions.'
        $cmd = Invoke-ViewerFixtureCmd (Join-Path $root 'Status.cmd') ''
        Require-ViewerTest ($cmd -match 'not-applicable' -and $cmd.Contains([string]$status.pid)) 'Status.cmd did not report the running fixture.'
        @{ version = $status.version; follow = $status.follow; humanReadable = $true; unattendedLaunch = $true; noArgumentUpdateGuide = $true }
    }

    Run-ViewerStep 'repeat-daily-start-and-follow-status-use-existing-run' {
        $status = & $statusScript
        $statePath = Join-Path $root '.ccv-state.json'
        $runRecordPath = Join-Path $root 'data\daily\current.json'
        $marker = Join-Path $status.run 'viewer-follow-state.tmp'
        $gate = Join-Path $status.run 'gate-show.tmp'
        $priorState = Read-ViewerJson $statePath
        $priorRun = Read-ViewerJson $runRecordPath
        try {
            # Keep the standalone fixture alive and check the Daily signal protocol
            # without discovering or foregrounding an actual Codex window.
            $dailyState = Read-ViewerJson $statePath
            $dailyRun = Read-ViewerJson $runRecordPath
            $dailyState.mode = 'Daily'; $dailyRun.mode = 'Daily'
            Write-ViewerJson $statePath $dailyState
            Write-ViewerJson $runRecordPath $dailyRun
            [IO.File]::WriteAllText($marker, 'following')
            $repeat = & $startScript
            Require-ViewerTest ($repeat.pid -eq $status.pid -and $repeat.follow -ceq 'following' -and [IO.File]::ReadAllText($gate) -ceq 'show') 'Repeat Daily Start did not signal the existing Viewer or read its follow state.'
            [IO.File]::WriteAllText($marker, 'unrecognized')
            $unknown = & $statusScript
            Require-ViewerTest ($unknown.follow -ceq 'unavailable') 'An unrecognized follow marker escaped into structured status.'
        } finally {
            Write-ViewerJson $statePath $priorState
            Write-ViewerJson $runRecordPath $priorRun
            [IO.File]::Delete($marker)
            [IO.File]::Delete($gate)
        }
        @{ reusedPid = $status.pid; gateShowWritten = $true; followStateBounded = $true }
    }

    Run-ViewerStep 'autostart-reports-and-changes-only-owned-state' {
        $registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
        $startupFixture = @{ entry = $null }
        function Get-ItemProperty([string]$LiteralPath, [string]$Name) {
            if ($LiteralPath -ne $registry -or $Name -ne 'CodexContextViewer') { throw 'Unexpected registry read.' }
            [pscustomobject]@{ CodexContextViewer = $startupFixture.entry }
        }
        function New-ItemProperty([string]$LiteralPath, [string]$Name, [string]$PropertyType, [string]$Value) {
            if ($LiteralPath -ne $registry -or $Name -ne 'CodexContextViewer' -or $PropertyType -ne 'String') { throw 'Unexpected registry write.' }
            $startupFixture.entry = $Value
        }
        function Remove-ItemProperty([string]$LiteralPath, [string]$Name) {
            if ($LiteralPath -ne $registry -or $Name -ne 'CodexContextViewer') { throw 'Unexpected registry deletion.' }
            $startupFixture.entry = $null
        }
        function Test-Path {
            [CmdletBinding()]
            param([string]$LiteralPath, [string]$PathType)
            if ($LiteralPath -eq $registry) { return $true }
            Microsoft.PowerShell.Management\Test-Path @PSBoundParameters
        }
        $statePath = Join-Path $root '.ccv-state.json'
        $priorState = Read-ViewerJson $statePath
        $autoStart = Join-Path $root 'AutoStart.ps1'
        try {
            $dailyState = Read-ViewerJson $statePath
            $dailyState.mode = 'Daily'
            Write-ViewerJson $statePath $dailyState
            $initial = & $autoStart
            $enable = & $autoStart -Enable
            $observed = & $autoStart
            $ownedCommand = $startupFixture.entry
            $disable = & $autoStart -Disable
            $startupFixture.entry = 'fixture owned by someone else'
            $foreign = & $autoStart
            $rejected = try { & $autoStart -Disable | Out-Null; $false } catch { $_.Exception.Message -match 'different Viewer' }
            Require-ViewerTest (!$initial.enabled -and $enable.enabled -and $observed.enabled -and $ownedCommand.Contains((Join-Path $root 'Start.ps1')) -and !$disable.enabled -and $foreign.ownedByAnother -and !$foreign.enabled -and $rejected -and $startupFixture.entry -ceq 'fixture owned by someone else') 'AutoStart misreported state or changed another installation.'
        } finally {
            Write-ViewerJson $statePath $priorState
        }
        @{ registryFixture = $true; observed = $observed.enabled; otherInstallationPreserved = $true }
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
        function Read-Host([string]$Prompt) { Write-Host "fixture-declined: $Prompt"; 'n' }
        $declined = (& $rollbackScript 6>&1 | Out-String)
        $targetVersion = (Get-ViewerVersion $root $before.previous).metadata.version
        $confirmationIndex = $declined.IndexOf('fixture-declined:', [StringComparison]::Ordinal)
        $targetIndex = $declined.IndexOf($targetVersion, [StringComparison]::Ordinal)
        $unchanged = & $statusScript
        Require-ViewerTest ($targetIndex -ge 0 -and $confirmationIndex -gt $targetIndex -and $unchanged.pid -eq $before.pid -and $unchanged.active -ceq $before.active) 'Rollback did not show and retain the current and target versions before confirmation.'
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
        function Read-Host([string]$Prompt) { Write-Host "fixture-declined: $Prompt"; 'n' }
        $declined = (& (Join-Path $root 'Uninstall.ps1') 6>&1 | Out-String)
        $dataIndex = $declined.IndexOf((Join-Path $root 'data'), [StringComparison]::Ordinal)
        $confirmationIndex = $declined.IndexOf('fixture-declined:', [StringComparison]::Ordinal)
        Require-ViewerTest ($dataIndex -ge 0 -and $confirmationIndex -gt $dataIndex -and [IO.File]::Exists($dataFile)) 'Uninstall did not summarize the retained data before confirmation.'
        $removed = & (Join-Path $root 'Uninstall.ps1') -Yes
        $repeated = & $uninstallScript -InstallRoot $root -Yes
        Require-ViewerTest ($removed.removed -and $removed.dataPreserved -and !$repeated.removed -and $repeated.dataPreserved) 'First or repeated uninstall returned an unexpected result.'
        $reinstalled = & (Join-Path $specification.payload 'Install.ps1') -InstallRoot $root -RuntimeMode Standalone -Force -Silent -NoStart 6>&1
        $final = & $uninstallScript -InstallRoot $root -Yes
        Require-ViewerTest (@($reinstalled).Count -eq 1 -and $reinstalled.installed -and !$reinstalled.running -and $reinstalled.active -ceq $specification.headId -and $reinstalled.webView2Version -and $reinstalled.installRoot -ieq $root -and $final.removed) 'Silent reinstallation did not return only the expected structured summary.'
        Require-ViewerTest ([IO.File]::ReadAllText($dataFile) -ceq '{"fixture":"keep-exactly"}') 'Uninstall or reinstall changed the Viewer data.'
        Require-ViewerTest (!(Test-Path -LiteralPath (Join-Path $root 'versions'))) 'Program files survived uninstall.'
        Require-ViewerTest (!(Test-Path -LiteralPath (Join-Path $root 'data\daily\runs'))) 'Viewer run files survived uninstall.'
        $remaining = @(Get-Process -Name 'ccv-host' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) })
        Require-ViewerTest ($remaining.Count -eq 0) 'Owned Viewer processes survived uninstall.'
        @{ dataPreserved = $true; idempotent = $true; reinstallPassed = $true; remainingOwnedProcesses = $remaining.Count }
    }

    if ($specification.authenticPriorRoot) {
        Run-ViewerStep 'published-prior-upgrade-and-rollback' {
            $authenticRoot = Join-Path (Split-Path -LiteralPath $root) 'published prior installation'
            $priorPackage = Get-ViewerPackage $specification.authenticPriorRoot
            $expectedPrior = $specification.authenticPriorVersion
            Require-ViewerTest ($expectedPrior -cmatch '^\d+\.\d+\.\d+$' -and $priorPackage.metadata.version -ceq $expectedPrior) 'Historical fixture is not the expected published version.'
            $authenticStatus = Join-Path $authenticRoot 'Status.ps1'
            $authenticStop = Join-Path $authenticRoot 'Stop.ps1'
            $oldInstall = Join-Path $specification.authenticPriorRoot 'Install.ps1'
            $sentinel = Join-Path $authenticRoot 'data\test-published-preferences.json'
            $statusWrapper = Join-Path $authenticRoot 'Status.cmd'
            try {
                $before = & $oldInstall -InstallRoot $authenticRoot -RuntimeMode Standalone -Yes
                Require-ViewerTest ($before.running -and $before.ready -and $before.active -ceq $priorPackage.id) 'The published prior version did not start.'
                [IO.File]::WriteAllText($sentinel, 'published-preferences-fixture')
                $originalWrapper = (Get-FileHash -LiteralPath $statusWrapper).Hash
                $upgrade = & (Join-Path $authenticRoot 'Update.ps1') -Archive $specification.archive -Sha256 $specification.sha256 -Yes
                $current = & $authenticStatus
                $human = Invoke-ViewerFixtureCmd $statusWrapper '-Human'
                Require-ViewerTest ($current.running -and $current.ready -and $current.active -ceq $specification.headId -and $current.previous -ceq $priorPackage.id -and $current.follow -ceq 'not-applicable' -and $human -match 'Codex Context Viewer' -and $human.Contains($current.version) -and $human.Contains([string]$current.pid)) 'The published prior version launcher did not dispatch to the updated structured and human controls.'
                Require-ViewerTest ((Get-FileHash -LiteralPath $current.executable).Hash -ceq $specification.executableSha256 -and (Get-FileHash -LiteralPath $statusWrapper).Hash -ceq $originalWrapper -and [IO.File]::ReadAllText($sentinel) -ceq 'published-preferences-fixture') 'An upgrade from the published prior version changed preserved data or launcher compatibility.'
                Assert-ViewerReleased $upgrade.replacedResult | Out-Null
                $rolled = & (Join-Path $authenticRoot 'Rollback.ps1') -Yes
                Require-ViewerTest ($rolled.running -and $rolled.ready -and $rolled.active -ceq $priorPackage.id -and $rolled.previous -ceq $specification.headId) 'The new rollback control did not start the published prior version.'
                Assert-ViewerReleased $rolled.replacedResult | Out-Null
                $removed = & (Join-Path $authenticRoot 'Uninstall.ps1') -Yes
                $repeat = & $uninstallScript -InstallRoot $authenticRoot -Yes
                Require-ViewerTest ($removed.removed -and !$repeat.removed -and $repeat.dataPreserved -and [IO.File]::ReadAllText($sentinel) -ceq 'published-preferences-fixture' -and !(Test-Path -LiteralPath (Join-Path $authenticRoot 'versions'))) 'Published upgrade/rollback did not retain data through repeated uninstall.'
                @{ prior = $priorPackage.id; activated = $current.active; rolledBack = $rolled.active; launcherPreserved = $true; dataPreserved = $true }
            } finally {
                if ((Test-Path -LiteralPath $authenticStop) -and (Get-ViewerRun $authenticRoot)) { & $authenticStop | Out-Null }
            }
        }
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
