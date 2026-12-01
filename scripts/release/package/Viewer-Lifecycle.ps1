#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$ViewerProduct = 'local.ccv.context-viewer'
$ViewerBinaries = @('ccv-host.exe', 'ContextViewer.Identity.exe', 'ContextViewer.Identity.Native.dll')
$ViewerCommands = @('Start', 'Stop', 'Status', 'Rollback', 'Update', 'AutoStart', 'ViewerCLI', 'Uninstall')
$ViewerControls = @('Viewer-Lifecycle.ps1', 'Viewer-Dispatch.ps1') + @($ViewerCommands | ForEach-Object { "$_.ps1"; "$_.cmd" })
$ViewerVersionFiles = $ViewerBinaries + @('Release-Notes.md', 'User-Guide.md', 'Third-Party-Notices.txt', 'build.json') + $ViewerControls
$ViewerPackageFiles = $ViewerVersionFiles + @('Install.ps1', 'Install.cmd')

function Get-ViewerWebViewRuntime {
    $client = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $machine = if ([Environment]::Is64BitProcess) { "HKLM:\SOFTWARE\WOW6432Node\$client" } else { "HKLM:\SOFTWARE\$client" }
    foreach ($key in @($machine, "HKCU:\SOFTWARE\$client")) {
        $value = (Get-ItemProperty -LiteralPath $key -Name 'pv' -ErrorAction SilentlyContinue).pv
        $version = $null
        if ([version]::TryParse($value, [ref]$version) -and $version -gt [version]'0.0.0.0') { return $version.ToString() }
    }
}

function Test-ViewerExplorerLaunch([string]$Command) {
    if ($Host.Name -cne 'ConsoleHost' -or ![Environment]::UserInteractive -or [Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { return $false }
    try {
        $self = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
        if (!$self) { return $false }
        $cmd = Get-CimInstance Win32_Process -Filter "ProcessId=$($self.ParentProcessId)"
        if (!$cmd -or $cmd.Name -ine 'cmd.exe' -or $cmd.SessionId -ne $self.SessionId) { return $false }
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($cmd.ParentProcessId)"
        $launcher = '(?i)(?:^|[\s\\"])' + [regex]::Escape("$Command.cmd") + '(?:[\s"]|$)'
        [bool]($parent -and $parent.Name -ieq 'explorer.exe' -and $parent.SessionId -eq $self.SessionId -and
            $parent.CreationDate -le $cmd.CreationDate -and $cmd.CreationDate -le $self.CreationDate -and
            $cmd.CommandLine -match '(?i)(?:^|\s)/c(?:\s|")' -and $cmd.CommandLine -match $launcher)
    } catch { $false }
}

function Wait-ViewerConsole {
    Write-Host '按任意键关闭此窗口。'
    [void][Console]::ReadKey($true)
}

function Assert-ViewerPlain([string]$Path) {
    for ($node = [IO.Path]::GetFullPath($Path); $node; $node = Split-Path -LiteralPath $node) {
        $item = Get-Item -LiteralPath $node -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Viewer paths cannot use a reparse point.' }
    }
}

function Get-ViewerChild([string]$Root, [string]$Relative) {
    $base = [IO.Path]::GetFullPath($Root).TrimEnd('\') + '\'
    $path = [IO.Path]::GetFullPath((Join-Path $Root $Relative))
    if (!$path.StartsWith($base, [StringComparison]::OrdinalIgnoreCase)) { throw 'The path is outside the Viewer installation.' }
    Assert-ViewerPlain $path
    $path
}

function Read-ViewerJson([string]$Path) {
    Assert-ViewerPlain $Path
    if (Test-Path -LiteralPath $Path -PathType Leaf) { Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json }
}

function Write-ViewerJson([string]$Path, $Object) {
    Assert-ViewerPlain $Path
    $temp = $Path + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    $format = [Text.UTF8Encoding]::new($false)
    try {
        [IO.File]::WriteAllText($temp, ($Object | ConvertTo-Json -Depth 16), $format)
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temp, $Path, [NullString]::Value) }
        else { [IO.File]::Move($temp, $Path) }
    } finally { [IO.File]::Delete($temp) }
}

function Get-ViewerRoot([string]$Path, [switch]$Initialize) {
    if (!$Path -or ![IO.Path]::IsPathRooted($Path)) { throw 'Use an absolute local installation path.' }
    $root = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($root -notmatch '^[A-Za-z]:\\.+') { throw 'A local subdirectory is required.' }
    Assert-ViewerPlain $root
    $codexRoots = @($env:CODEX_HOME; if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.codex' })
    foreach ($codex in $codexRoots) {
        if (!$codex -or ![IO.Path]::IsPathRooted($codex)) { continue }
        $codex = [IO.Path]::GetFullPath($codex).TrimEnd('\')
        if ($root -ieq $codex -or $root.StartsWith($codex + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'The Codex profile cannot be used as a Viewer installation.'
        }
    }
    $marker = Get-ViewerChild $root '.ccv-install.json'
    $flag = Read-ViewerJson $marker
    if (!$flag -and $Initialize) {
        if ((Test-Path -LiteralPath $root) -and (!(Test-Path -LiteralPath $root -PathType Container) -or (Get-ChildItem -LiteralPath $root -Force | Select-Object -First 1))) {
            throw 'Choose an empty directory or a previously installed Viewer directory.'
        }
        [IO.Directory]::CreateDirectory($root) | Out-Null
        Write-ViewerJson $marker @{ schema = 1; product = $ViewerProduct }
        $flag = Read-ViewerJson $marker
    }
    if (!$flag -or $flag.schema -ne 1 -or $flag.product -cne $ViewerProduct) { throw 'Viewer installation marker missing or invalid.' }
    $root
}

function Invoke-ViewerLocked([string]$Path, [scriptblock]$Operation) {
    $lockRoot = [IO.Path]::GetFullPath($Path).TrimEnd('\').ToUpperInvariant()
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $id = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($lockRoot))).Replace('-', '').Substring(0,32) }
    finally { $sha.Dispose() }
    $mutex = [Threading.Mutex]::new($false, "Local\CodexContextViewer.Install.$id")
    $held = $false
    try {
        try { $held = $mutex.WaitOne(25000) } catch [Threading.AbandonedMutexException] { $held = $true }
        if (!$held) { throw 'A Viewer operation is already running.' }
        & $Operation
    } finally {
        if ($held) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Get-ViewerPackage([string]$Path) {
    Assert-ViewerPlain $Path
    $manifestPath = Get-ViewerChild $Path 'package.json'
    if ((Get-Item -LiteralPath $manifestPath -Force).Length -gt 128KB) { throw 'Package manifest is too large.' }
    $manifest = Read-ViewerJson $manifestPath
    if (!$manifest -or $manifest.schema -ne 1 -or $manifest.product -cne $ViewerProduct -or $manifest.architecture -cne 'windows-x64' -or
        $manifest.version -cnotmatch '^\d+\.\d+\.\d+$' -or $manifest.channel -cnotmatch '^(stable|preview)$' -or @($manifest.files).Count -ne $ViewerPackageFiles.Count) {
        throw 'Invalid Windows x64 Viewer package manifest.'
    }
    $seen = @{}
    foreach ($file in $manifest.files) {
        if ($file.name -cnotin $ViewerPackageFiles -or $seen.ContainsKey($file.name) -or $file.sha256 -cnotmatch '^[A-F0-9]{64}$') { throw 'Unexpected package asset.' }
        $seen.Add($file.name, $file.sha256)
        $pathOfFile = Get-ViewerChild $Path $file.name
        if (!(Test-Path -LiteralPath $pathOfFile -PathType Leaf) -or (Get-FileHash -LiteralPath $pathOfFile -Algorithm SHA256).Hash -cne $file.sha256) {
            throw "Package asset verification failed: $($file.name)"
        }
        if ($file.name -cin $ViewerBinaries -and (Get-AuthenticodeSignature -LiteralPath $pathOfFile).Status -notin @('NotSigned','Valid')) {
            throw "Package has an invalid Authenticode signature: $($file.name)"
        }
    }
    $manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash
    [pscustomobject]@{ metadata = $manifest; id = "$($manifest.version)-$($manifestHash.Substring(0,12))" }
}

function Get-ViewerVersionDir([string]$Root, [string]$Id) {
    if ($Id -cnotmatch '^\d+\.\d+\.\d+-[A-F0-9]{12}$') { throw 'Invalid Viewer version identifier.' }
    Get-ViewerChild $Root "versions\$Id"
}

function Get-ViewerVersion([string]$Root, [string]$Id, [switch]$VerifyFiles) {
    $path = Get-ViewerVersionDir $Root $Id
    $manifestPath = Get-ViewerChild $path 'package.json'
    $manifest = Read-ViewerJson $manifestPath
    if (!$manifest -or $manifest.schema -ne 1 -or $manifest.product -cne $ViewerProduct -or $manifest.architecture -cne 'windows-x64' -or
        $manifest.version -cnotmatch '^\d+\.\d+\.\d+$' -or $manifest.channel -cnotmatch '^(stable|preview)$') { throw 'Installed Viewer version manifest is invalid.' }
    $hash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.Substring(0,12)
    if ($Id -cne "$($manifest.version)-$hash") { throw 'Installed Viewer version manifest identity mismatch.' }
    foreach ($name in $ViewerVersionFiles) {
        $expected = @($manifest.files | Where-Object name -CEQ $name)
        if ($expected.Count -ne 1 -or $expected[0].sha256 -cnotmatch '^[A-F0-9]{64}$') { throw 'Installed Viewer version manifest is incomplete.' }
        $file = Get-ViewerChild $path $name
        if (!(Test-Path -LiteralPath $file -PathType Leaf) -or ($VerifyFiles -and (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -cne $expected[0].sha256)) {
            throw "Installed asset verification failed: $name"
        }
    }
    [pscustomobject]@{ path = $path; metadata = $manifest }
}

function Clear-ViewerTree([string]$Root, [string]$Relative) {
    $path = Get-ViewerChild $Root $Relative
    if (!(Test-Path -LiteralPath $path)) { return }
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($path)
    while ($pending.Count) {
        foreach ($item in (Get-ChildItem -LiteralPath ($pending.Pop()) -Force)) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Viewer cleanup refused a reparse point.' }
            if ($item.PSIsContainer) { $pending.Push($item.FullName) }
        }
    }
    Remove-Item -LiteralPath $path -Force -Recurse
}

function Remove-ViewerVersions([string]$Root) {
    $directory = Get-ViewerChild $Root 'versions'
    if (!(Test-Path -LiteralPath $directory -PathType Container)) { return }
    foreach ($item in (Get-ChildItem -LiteralPath $directory -Force)) {
        if (!$item.PSIsContainer -or $item.Name -cnotmatch '^(\d+\.\d+\.\d+-[A-F0-9]{12}|\.staged-[a-f0-9]{32})$') {
            throw 'Unexpected files in the program directory. Viewer cleanup preserved them.'
        }
    }
    Clear-ViewerTree $Root 'versions'
}

function Read-ViewerState([string]$Root) {
    $state = Read-ViewerJson (Get-ViewerChild $Root '.ccv-state.json')
    if ($state -and (!$state.active -or $state.channel -cnotmatch '^(stable|preview)$' -or $state.mode -cnotmatch '^(Daily|Standalone)$')) { throw 'Invalid Viewer active state.' }
    $state
}

function Get-ViewerRun([string]$Root) {
    $recordPath = Get-ViewerChild $Root 'data\daily\current.json'
    $record = Read-ViewerJson $recordPath
    if (!$record) { return }
    if ($record.run -cnotmatch '^\d{8}_\d{9}-[a-f0-9]{8}$' -or $record.mode -cnotmatch '^(Daily|Standalone)$') { throw 'Invalid Viewer running instance record.' }
    $exe = Get-ViewerChild (Get-ViewerVersionDir $Root $record.id) 'ccv-host.exe'
    $path = Get-ViewerChild $Root "data\daily\runs\$($record.run)"
    $process = Get-Process -Id ([int]$record.pid) -ErrorAction SilentlyContinue
    if ($process -and !$process.HasExited -and $process.Path -ieq $exe -and $process.StartTime.ToUniversalTime().Ticks -eq [long]$record.started) {
        [pscustomobject]@{ process = $process; run = $path; id = $record.id; mode = $record.mode; executable = $exe }
    }
}

function Get-ViewerStatus([string]$Root) {
    $state = Read-ViewerState $Root
    $instance = Get-ViewerRun $Root
    $readiness = if ($instance) { Get-ViewerChild $instance.run 'webview-ready.tmp' }
    $version = if ($state) { (Get-ViewerVersion $Root $state.active).metadata.version }
    $follow = 'stopped'
    if ($instance -and $instance.mode -ceq 'Standalone') { $follow = 'not-applicable' }
    if ($instance -and $instance.mode -ceq 'Daily') {
        $follow = 'unavailable'
        $marker = Get-ViewerChild $instance.run 'viewer-follow-state.tmp'
        try {
            if ([IO.File]::Exists($marker) -and [IO.FileInfo]::new($marker).Length -le 64) {
                $markerValue = [IO.File]::ReadAllText($marker).Trim()
                if ($markerValue -cin @('waiting', 'following', 'paused', 'unavailable')) { $follow = $markerValue }
            }
        } catch [IO.IOException] { }
    }
    [pscustomobject]@{
        installed = [bool]$state; running = [bool]$instance; ready = [bool]($readiness -and (Test-Path -LiteralPath $readiness -PathType Leaf))
        pid = $instance.process.Id; active = $state.active; previous = $state.previous
        channel = $state.channel; executable = $instance.executable; run = $instance.run
        version = $version; follow = $follow
    }
}

function Stop-Viewer([string]$Root) {
    $instance = Get-ViewerRun $Root
    $record = Get-ViewerChild $Root 'data\daily\current.json'
    if (!$instance) {
        if ([IO.File]::Exists($record)) { [IO.File]::Delete($record) }
        return
    }
    $stop = Get-ViewerChild $instance.run 'gate-stop.tmp'
    [IO.File]::WriteAllText($stop, 'stop')
    if (!$instance.process.WaitForExit(18000)) { throw 'Viewer is still exiting. Existing version and data were preserved.' }
    $resultPath = Get-ViewerChild $instance.run 'result.json'
    $result = Read-ViewerJson $resultPath
    if (!$result.watchReleased -or !$result.supervisor.webviewAndTemporaryDirectoriesRemoved -or $null -eq $result.supervisor.remainingJobProcesses -or $result.supervisor.remainingJobProcesses -ne 0) {
        throw 'Viewer exit did not report complete cleanup. Existing version and data were preserved.'
    }
    [IO.File]::Delete($record)
    $resultPath
}

function Start-Viewer([string]$Root, [string]$Id, [string]$Mode) {
    if ($Mode -cnotmatch '^(Daily|Standalone)$') { throw 'Invalid Viewer start mode.' }
    $existing = Get-ViewerRun $Root
    if ($existing) {
        if ($existing.id -ceq $Id -and $existing.mode -ceq $Mode -and (Test-Path -LiteralPath (Get-ViewerChild $existing.run 'webview-ready.tmp') -PathType Leaf)) {
            if ($Mode -ceq 'Daily') {
                [IO.File]::WriteAllText((Get-ViewerChild $existing.run 'gate-show.tmp'), 'show')
            }
            return
        }
        throw 'A Viewer instance is already running.'
    }
    $version = Get-ViewerVersion $Root $Id -VerifyFiles
    $exe = Get-ViewerChild $version.path 'ccv-host.exe'
    $runId = (Get-Date -Format 'yyyyMMdd_HHmmssfff') + '-' + [Guid]::NewGuid().ToString('N').Substring(0,8)
    $path = Get-ViewerChild $Root "data\daily\runs\$runId"
    $record = Get-ViewerChild $Root 'data\daily\current.json'
    $temporary = Get-ViewerChild $Root 'data\daily\launch-tmp'
    [IO.Directory]::CreateDirectory($temporary) | Out-Null
    $options = [Diagnostics.ProcessStartInfo]::new($exe)
    $options.Arguments = '--portable-root "' + $Root + '" --' + $Mode.ToLowerInvariant() + ' --run-root "' + $path + '"'
    $options.WorkingDirectory = $version.path
    $options.UseShellExecute = $false
    $options.CreateNoWindow = $true
    $options.EnvironmentVariables['TEMP'] = $temporary
    $options.EnvironmentVariables['TMP'] = $temporary
    $options.EnvironmentVariables.Remove('CCV_GATE_THREAD_A')
    $options.EnvironmentVariables.Remove('CCV_GATE_THREAD_B')
    $process = [Diagnostics.Process]::Start($options)
    $ready = Get-ViewerChild $path 'webview-ready.tmp'
    try {
        Write-ViewerJson $record @{ pid = $process.Id; started = $process.StartTime.ToUniversalTime().Ticks; run = $runId; id = $Id; mode = $Mode }
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while (!$process.HasExited -and !(Test-Path -LiteralPath $ready -PathType Leaf) -and $clock.Elapsed.TotalSeconds -lt 20) { Start-Sleep -Milliseconds 90 }
        if ($process.HasExited -or !(Test-Path -LiteralPath $ready -PathType Leaf)) { throw 'Viewer failed to start or did not become ready.' }
    } catch {
        if (!$process.HasExited) {
            try {
                if (Test-Path -LiteralPath $path -PathType Container) { [IO.File]::WriteAllText((Get-ViewerChild $path 'gate-stop.tmp'), 'stop') }
                if (!$process.WaitForExit(4000)) { $process.Kill(); $process.WaitForExit() }
            } catch [InvalidOperationException] { if (!$process.HasExited) { throw } }
        }
        [IO.File]::Delete($record)
        throw
    } finally { $process.Dispose() }
}

function Install-ViewerVersion([string]$Root, [string]$PackagePath, $Package) {
    $final = Get-ViewerVersionDir $Root $Package.id
    if (Test-Path -LiteralPath $final) { Get-ViewerVersion $Root $Package.id -VerifyFiles | Out-Null; return }
    $stageRelative = 'versions\.staged-' + [Guid]::NewGuid().ToString('N')
    $stage = Get-ViewerChild $Root $stageRelative
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    try {
        foreach ($asset in $ViewerVersionFiles + @('package.json')) {
            [IO.File]::Copy((Get-ViewerChild $PackagePath $asset), (Get-ViewerChild $stage $asset))
            $copied = Get-ViewerChild $stage $asset
            $expected = if ($asset -eq 'package.json') { (Get-FileHash -LiteralPath (Get-ViewerChild $PackagePath $asset)).Hash }
                else { @($Package.metadata.files | Where-Object name -CEQ $asset)[0].sha256 }
            if ((Get-FileHash -LiteralPath $copied).Hash -cne $expected) { throw 'A staged asset changed after package verification.' }
        }
        [IO.Directory]::Move($stage, $final)
    } finally { Clear-ViewerTree $Root $stageRelative }
    Get-ViewerVersion $Root $Package.id -VerifyFiles | Out-Null
}

function Install-ViewerForwarders([string]$Root, $Package) {
    $verified = (Get-ViewerVersion $Root $Package.id -VerifyFiles).path
    foreach ($asset in $ViewerControls) {
        $target = Get-ViewerChild $Root $asset
        if ([IO.File]::Exists($target)) { continue }
        $command = [IO.Path]::GetFileNameWithoutExtension($asset)
        if ([IO.Path]::GetExtension($asset) -ceq '.ps1' -and $command -cin $ViewerCommands) {
            $forward = '& (Join-Path $PSScriptRoot ''Viewer-Dispatch.ps1'') ''' + $command + ''' @args' + "`r`n"
            [IO.File]::WriteAllText($target, $forward, [Text.Encoding]::ASCII)
        } else { [IO.File]::Copy((Get-ViewerChild $verified $asset), $target) }
    }
}

function Switch-ViewerVersion([string]$Root, [string]$Id, [string]$Channel, [string]$Mode, [switch]$NoStart) {
    $config = Get-ViewerChild $Root '.ccv-state.json'
    $old = Read-ViewerState $Root
    $instance = Get-ViewerRun $Root
    if ($old -and $old.active -ceq $Id -and $old.mode -ceq $Mode) {
        if (!$NoStart) { Start-Viewer $Root $Id $Mode }
        Get-ViewerStatus $Root
        return
    }
    Get-ViewerVersion $Root $Id -VerifyFiles | Out-Null
    if ($instance) { $released = Stop-Viewer $Root }
    try {
        if (!$NoStart) { Start-Viewer $Root $Id $Mode }
        $prior = if ($old) { if ($old.active -ceq $Id) { $old.previous } else { $old.active } }
        Write-ViewerJson $config @{ active = $Id; previous = $prior; channel = $Channel; mode = $Mode }
    } catch {
        $failure = $_.Exception.Message
        if (Get-ViewerRun $Root) { Stop-Viewer $Root | Out-Null }
        if ($instance) {
            try { Start-Viewer $Root $instance.id $instance.mode }
            catch { throw "Activation failed ($failure). Previous version and data remain, but restart failed: $($_.Exception.Message)" }
            throw "Activation failed ($failure). The previous Viewer was restarted."
        }
        throw "Activation failed ($failure). Existing Viewer data was preserved."
    }
    Get-ViewerStatus $Root | Add-Member -NotePropertyName replacedResult -NotePropertyValue $released -PassThru
}

function Test-ViewerUpdate([string]$Root, [string]$Archive, [string]$Sha256, [switch]$Apply, [switch]$Remember) {
    if ($Sha256 -notmatch '^[A-F0-9a-f]{64}$') { throw 'Provide the published SHA256 from a trusted source.' }
    $zipPath = [IO.Path]::GetFullPath($Archive)
    Assert-ViewerPlain $zipPath
    $stageRelative = 'data\.update-' + [Guid]::NewGuid().ToString('N')
    $stage = Get-ViewerChild $Root $stageRelative
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    try {
        $stream = [IO.File]::Open($zipPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        try {
            if ($stream.Length -gt 400MB -or (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ine $Sha256) { throw 'Update archive verification failed.' }
            $stream.Position = 0
            Add-Type -AssemblyName System.IO.Compression
            $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read, $true)
            try {
                $allowed = $ViewerPackageFiles + @('package.json')
                if ($zip.Entries.Count -ne $allowed.Count) { throw 'Invalid update archive entry count.' }
                $seen = @{}
                $total = 0L
                $buffer = [byte[]]::new(65536)
                foreach ($entry in $zip.Entries) {
                    $name = $entry.FullName
                    $total += $entry.Length
                    if ($name -cnotin $allowed -or $seen.ContainsKey($name) -or $total -gt 512MB -or
                        ($entry.ExternalAttributes -band [int][IO.FileAttributes]::ReparsePoint) -or (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) { throw 'Unexpected update archive entry.' }
                    $seen.Add($name, $true)
                    $target = [IO.File]::Open((Get-ViewerChild $stage $name), [IO.FileMode]::CreateNew)
                    $entryStream = $entry.Open()
                    try {
                        $remaining = $entry.Length
                        while (($bytes = $entryStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                            $remaining -= $bytes
                            if ($remaining -lt 0) { throw 'Update archive entry exceeds its declared length.' }
                            $target.Write($buffer, 0, $bytes)
                        }
                        if ($remaining -ne 0) { throw 'Update archive entry is incomplete.' }
                    } finally { $entryStream.Dispose(); $target.Dispose() }
                }
            } finally { $zip.Dispose() }
        } finally { $stream.Dispose() }
        $package = Get-ViewerPackage $stage
        $state = Read-ViewerState $Root
        if (!$state -or $state.channel -cne $package.metadata.channel) { throw 'The update archive does not match the selected Viewer channel.' }
        $current = Get-ViewerVersion $Root $state.active
        $available = [version]$package.metadata.version -gt [version]$current.metadata.version
        if ($Remember) {
            Write-ViewerJson (Get-ViewerChild $Root 'data\update-source.json') @{ archive = $zipPath; sha256 = $Sha256.ToUpperInvariant() }
        }
        if ($Apply -and $available) {
            Install-ViewerVersion $Root $stage $package
            Switch-ViewerVersion $Root $package.id $state.channel $state.mode
        } else {
            [pscustomobject]@{ available = $available; installed = $current.metadata.version; candidate = $package.metadata.version; channel = $state.channel; sha256 = $Sha256.ToUpperInvariant(); applied = $false }
        }
    } finally { Clear-ViewerTree $Root $stageRelative }
}

function Write-ViewerUpdateSummary([string]$Root, $Check) {
    $state = Read-ViewerState $Root
    if (!$state) { return }
    $summary = @{ status = 'unavailable'; available = $false; channel = $state.channel; checkedAt = [DateTimeOffset]::Now.ToString('o') }
    if ($Check) {
        $summary.status = 'checked'
        $summary.available = $Check.available
        $summary.candidate = $Check.candidate
    }
    $path = Get-ViewerChild $Root 'data\update-available.json'
    [IO.Directory]::CreateDirectory((Split-Path -LiteralPath $path)) | Out-Null
    Write-ViewerJson $path $summary
}

function Save-ViewerUpdateCheck([string]$Root) {
    try {
        $configured = Read-ViewerJson (Get-ViewerChild $Root 'data\update-source.json')
        if (!$configured) { return }
        $check = Test-ViewerUpdate $Root $configured.archive $configured.sha256
    } catch { $check = $null }
    Write-ViewerUpdateSummary $Root $check
}

function Get-ViewerAutoStart([string]$Root) {
    $start = Get-ViewerChild $Root 'Start.ps1'
    $registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $name = 'CodexContextViewer'
    $command = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $start + '"'
    $prior = (Get-ItemProperty -LiteralPath $registry -Name $name -ErrorAction SilentlyContinue).$name
    [pscustomobject]@{ enabled = ($prior -ieq $command); ownedByAnother = [bool]($prior -and $prior -ine $command); scope = 'current-user' }
}

function Set-ViewerAutoStart([string]$Root, [bool]$Enabled, [switch]$IgnoreOther) {
    $state = Get-ViewerAutoStart $Root
    if ($state.ownedByAnother) {
        if ($IgnoreOther) { return }
        throw 'A different Viewer installation owns the startup entry.'
    }
    $registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
    $name = 'CodexContextViewer'
    if ($Enabled -and !$state.enabled) {
        $start = Get-ViewerChild $Root 'Start.ps1'
        $command = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $start + '"'
        if (!(Test-Path -LiteralPath $registry)) { New-Item -Path $registry -Force | Out-Null }
        New-ItemProperty -LiteralPath $registry -Name $name -PropertyType String -Value $command | Out-Null
    }
    if (!$Enabled -and $state.enabled) { Remove-ItemProperty -LiteralPath $registry -Name $name }
    Get-ViewerAutoStart $Root
}
