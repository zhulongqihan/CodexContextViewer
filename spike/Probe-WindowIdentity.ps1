[CmdletBinding()]
param(
    [ValidateSet('List', 'Probe')][string]$Mode = 'List',
    [string[]]$WindowHandle,
    [string[]]$Reference
)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
$runRoot = $ccvRunRoot
$output = Join-Path $runRoot ('build\Probe-WindowIdentity-' + [Guid]::NewGuid().ToString('N') + '.exe')
$tmp = Join-Path $runRoot 'tmp'
foreach ($path in @($output, $tmp)) { Assert-ViewerDevPath $path }
if ($Mode -eq 'Probe' -and $env:CCV_DISABLE_ROLLOUTS -eq '1') { throw 'Live window identity probing is disabled for this environment.' }
foreach ($directory in @((Split-Path -LiteralPath $output), $tmp)) { [IO.Directory]::CreateDirectory($directory) | Out-Null }

function Invoke-IdentityProcess {
    param([string]$Exe, [string[]]$Arguments, [string[]]$InputLines)

    $start = [Diagnostics.ProcessStartInfo]::new($Exe)
    foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    $start.WorkingDirectory = $runRoot
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.Environment['TEMP'] = $tmp
    $start.Environment['TMP'] = $tmp
    $process = [Diagnostics.Process]::Start($start)
    try {
        foreach ($line in $InputLines) { $process.StandardInput.WriteLine($line) }
        $process.StandardInput.Close()
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(12000)) {
            $process.Kill()
            $process.WaitForExit()
            throw 'Identity probe or compiler exceeded 12 seconds and was stopped.'
        }
        if ($process.ExitCode -ne 0) {
            if ($Exe -eq $output) { throw "Identity probe returned exit code $($process.ExitCode)." }
            throw "Compiler failed. $($stdout.GetAwaiter().GetResult()) $($stderr.GetAwaiter().GetResult())"
        }
        return $stdout.GetAwaiter().GetResult()
    }
    finally {
        if (!$process.HasExited) {
            $process.Kill()
            $process.WaitForExit()
        }
        $process.Dispose()
    }
}

$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$wpf = Join-Path $framework 'WPF'
$source = Join-Path $PSScriptRoot 'Probe-WindowIdentity.cs'
$libraries = @('UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll')
$arguments = @('/nologo', '/noconfig', '/platform:x64', '/codepage:65001', '/utf8output', "/out:$output", ('/reference:' + (Join-Path $framework 'System.dll')))
$arguments += $libraries | ForEach-Object { '/reference:' + (Join-Path $wpf $_) }
try {
    $null = Invoke-IdentityProcess -Exe (Join-Path $framework 'csc.exe') -Arguments ($arguments + $source)

    if ($Mode -eq 'List') {
        foreach ($line in (Invoke-IdentityProcess -Exe $output -Arguments @('list')).Split("`n", [StringSplitOptions]::RemoveEmptyEntries)) {
            $parts = $line.TrimEnd("`r").Split("`t")
            if ($parts.Count -ne 8) { throw 'Unexpected window metadata.' }
            [pscustomobject]@{
                Handle = $parts[0]
                Left = [int]$parts[1]
                Top = [int]$parts[2]
                Right = [int]$parts[3]
                Bottom = [int]$parts[4]
                DPI = [int]$parts[5]
                State = $parts[6]
                Foreground = $parts[7] -ceq 'foreground'
            }
        }
        return
    }

    if ($WindowHandle.Count -ne 2 -or $Reference.Count -ne 2) { throw 'Probe requires two synthetic HWNDs and two independent references.' }
    foreach ($line in (Invoke-IdentityProcess -Exe $output -Arguments (@('probe') + $WindowHandle) -InputLines $Reference).Split("`n", [StringSplitOptions]::RemoveEmptyEntries)) {
        $parts = $line.TrimEnd("`r").Split("`t")
        if ($parts.Count -ne 8) { throw 'Unexpected UI Automation result.' }
        [pscustomobject]@{
            Window = $parts[0]
            SyntheticMarker = $parts[1]
            Identity = $parts[2]
            ElementsInspected = [int]$parts[3]
            Reason = $parts[4]
            Property = $parts[5]
            MarkerSource = $parts[6]
            Documents = [int]$parts[7]
        }
    }
}
finally { [IO.File]::Delete($output) }
