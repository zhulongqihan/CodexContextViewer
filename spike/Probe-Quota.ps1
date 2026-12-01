[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9A-Fa-f]+$')][string]$WindowHandle,
    [ValidateSet('Inspect','OpenSettings','OpenUsage','Restore','Escape','Back','Capture')][string]$Mode = 'Inspect'
)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
if ($env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'Live quota inspection is disabled for this environment.' }
$runRoot = $ccvRunRoot
$output = Join-Path $runRoot ('build\Probe-Quota-' + [Guid]::NewGuid().ToString('N') + '.exe')
$tmp = Join-Path $runRoot 'tmp'
foreach ($path in @($output, $tmp)) { Assert-ViewerDevPath $path }
foreach ($directory in @((Split-Path -LiteralPath $output), $tmp)) { [IO.Directory]::CreateDirectory($directory) | Out-Null }

function Invoke-QuotaProcess([string]$Exe, [string[]]$Arguments) {
    $start = [Diagnostics.ProcessStartInfo]::new($Exe)
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    $start.WorkingDirectory = $runRoot
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.Environment['TEMP'] = $tmp
    $start.Environment['TMP'] = $tmp
    $process = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(12000)) {
            $process.Kill()
            $process.WaitForExit()
            throw 'Usage probe timed out.'
        }
        if ($process.ExitCode -ne 0) {
            if ($Exe -eq $output) { throw "Usage probe exit code $($process.ExitCode)." }
            throw "Compiler failed. $($stdout.GetAwaiter().GetResult()) $($stderr.GetAwaiter().GetResult())"
        }
        return $stdout.GetAwaiter().GetResult().TrimEnd([char]13, [char]10)
    }
    finally { $process.Dispose() }
}

$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$wpf = Join-Path $framework 'WPF'
$arguments = @('/nologo','/noconfig','/platform:x64','/codepage:65001','/utf8output','/main:ProbeQuota',"/out:$output")
$arguments += @('System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll') | ForEach-Object { '/reference:' + (Join-Path $framework $_) }
$arguments += @('UIAutomationClient.dll','UIAutomationTypes.dll','WindowsBase.dll') | ForEach-Object { '/reference:' + (Join-Path $wpf $_) }
$arguments += (Join-Path $PSScriptRoot 'Probe-WindowIdentity.cs'), (Join-Path $PSScriptRoot 'OverlayNative.cs'), (Join-Path $PSScriptRoot 'Probe-Quota.cs')
try {
    $null = Invoke-QuotaProcess -Exe (Join-Path $framework 'csc.exe') -Arguments $arguments
    Invoke-QuotaProcess -Exe $output -Arguments @($Mode,$WindowHandle)
}
finally { [IO.File]::Delete($output) }
