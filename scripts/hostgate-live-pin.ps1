#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$RunRoot,
    [switch]$BuildOnly,
    [ValidatePattern('^0x[0-9a-fA-F]+$')][string]$PanelHwnd,
    [ValidatePattern('^0x[0-9a-fA-F]+$')][string]$ConfirmedHostHwnd,
    [ValidateRange(1, 4294967295)][uint32]$ViewerWorkerPid,
    [string]$SyntheticReferenceB,
    [ValidateSet('Cycle','Pin','Observe','Unpin')][string]$Operation = 'Cycle'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$runtime = $ccvRunRoot
if (!$BuildOnly -and $env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'The current environment permits compilation only.' }
$run = [IO.Path]::GetFullPath($RunRoot)
if (!$run.StartsWith($runtime + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Use a separate directory under the Viewer runtime.'
}
$source = Join-Path $PSScriptRoot 'hostgate-live-pin.cpp'
$compiler = Join-Path $PSScriptRoot 'hostgate-live-pin-build.cmd'
$exe = Join-Path $run 'own-panel-pin.exe'
$report = Join-Path $run 'own-panel-pin.json'
foreach ($path in @($source, $compiler, $exe, $report)) {
    for ($part = $path; $part; $part = Split-Path -LiteralPath $part) {
        $check = Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        if ($check -and ($check.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'The panel test rejects reparse points.'
        }
    }
}
if ($BuildOnly -and ($PanelHwnd -or $ConfirmedHostHwnd -or $ViewerWorkerPid -or $SyntheticReferenceB -or $Operation -ne 'Cycle')) { throw 'BuildOnly takes no window or chat references.' }
if (!$BuildOnly) {
    $id = [guid]::Empty
    $reference = $SyntheticReferenceB -creplace '^codex://threads/', ''
    if (!$PanelHwnd -or !$ViewerWorkerPid -or ![guid]::TryParseExact($reference, 'D', [ref]$id) -or $id -eq [guid]::Empty) {
        throw 'Provide the exact foreground Viewer panel, worker PID and approved synthetic B reference.'
    }
}
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
    $toolchain = & $vswhere -latest -products '*' -find 'VC\Auxiliary\Build\vcvars64.bat' | Select-Object -First 1
    if (!$toolchain) { throw 'The existing Windows x64 C++ toolchain is required.' }
    [IO.Directory]::CreateDirectory($run) | Out-Null
    $oldTemp = $env:TEMP
    $oldTmp = $env:TMP
    $env:TEMP = $run
    $env:TMP = $run
    Push-Location -LiteralPath $run
    try {
        & $compiler $toolchain $source $exe | Out-Host
        if ($LASTEXITCODE) { throw 'Building the native Viewer panel test failed.' }
    }
    finally {
        Pop-Location
        $env:TEMP = $oldTemp
        $env:TMP = $oldTmp
    }
}
if ($BuildOnly) { return $exe }
if (Test-Path -LiteralPath $report) { throw 'Use a new directory for each panel test attempt.' }

$start = [Diagnostics.ProcessStartInfo]::new($exe)
$start.WorkingDirectory = $run
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.ArgumentList.Add($PanelHwnd.Substring(2))
$start.ArgumentList.Add($ViewerWorkerPid.ToString([Globalization.CultureInfo]::InvariantCulture))
$start.ArgumentList.Add($(if ($ConfirmedHostHwnd) { $ConfirmedHostHwnd.Substring(2) } else { 'none' }))
$start.ArgumentList.Add($Operation)
$viewerImage = Join-Path $runtime 'm1-target/debug/ccv-host.exe'
Assert-ViewerDevPath $viewerImage
if (!(Test-Path -LiteralPath $viewerImage -PathType Leaf)) { throw 'Build the native HostGate program before running the panel probe.' }
$start.ArgumentList.Add($viewerImage)
$child = [Diagnostics.Process]::Start($start)
try {
    $stdout = $child.StandardOutput.ReadToEndAsync()
    $stderr = $child.StandardError.ReadToEndAsync()
    $child.StandardInput.WriteLine('codex://threads/' + $id.ToString('D'))
    $child.StandardInput.Close()
    $timedOut = !$child.WaitForExit(25000)
    if ($timedOut) { $child.Kill(); $child.WaitForExit() }
    $raw = $stdout.GetAwaiter().GetResult()
    $null = $stderr.GetAwaiter().GetResult()
    $result = if ($raw) { $raw | ConvertFrom-Json -AsHashtable } else { @{ scope = 'viewer-owned-panel' } }
    $result.exitCode = $child.ExitCode
    $result.timedOut = $timedOut
    $result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $report -Encoding utf8NoBOM
    [pscustomobject]$result
}
finally {
    if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }
    $child.Dispose()
}
