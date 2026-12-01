$ErrorActionPreference = 'Stop'

. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
$sourceRoot = $ccvSourceRoot
$runtimeRoot = $ccvRunRoot
$evidenceRoot = Join-Path $runtimeRoot 'route-a'
$utf8 = New-Object System.Text.UTF8Encoding($false)

Assert-ViewerDevPath $evidenceRoot
[IO.Directory]::CreateDirectory($evidenceRoot) | Out-Null

$packageList = @(Get-AppxPackage -Name OpenAI.Codex)
if ($packageList.Count -ne 1) {
    throw 'The target Store package could not be uniquely identified.'
}
$pkg = $packageList[0]
$manifest = Get-AppxPackageManifest -Package $pkg
$appEntries = @($manifest.SelectNodes("//*[local-name()='Application']") | ForEach-Object {
    [ordered]@{ id = $_.Id; executable = $_.Executable }
})
$extensions = @($manifest.SelectNodes("//*[local-name()='Extension']") | ForEach-Object {
    [ordered]@{
        category = $_.Category
        names = @($_.SelectNodes('.//*[@Name]') | ForEach-Object { $_.Name })
    }
})
$startApps = @(Get-StartApps | Where-Object AppID -Like "$($pkg.PackageFamilyName)!*" |
    ForEach-Object { [ordered]@{ name = $_.Name; id = $_.AppID } })
$otherPackage = @(Get-AppxPackage -Name OpenAI.ChatGPT-Desktop | ForEach-Object {
    [ordered]@{ name = $_.Name; architecture = $_.Architecture.ToString(); version = $_.Version.ToString() }
})
$packagePath = $pkg.InstallLocation.TrimEnd('\') + '\'
$processes = @(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe' OR Name = 'codex.exe'" -Property ProcessId,Name,ExecutablePath |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($packagePath, [StringComparison]::OrdinalIgnoreCase) })
$processIds = @($processes | ForEach-Object { [int]$_.ProcessId })
$netstatPath = Join-Path ([Environment]::SystemDirectory) 'netstat.exe'
$listeners = @(foreach ($protocol in @('tcp','tcpv6')) {
    $netstatRows = & $netstatPath -ano -p $protocol
    if ($LASTEXITCODE -ne 0) { throw "netstat failed for $protocol" }
    foreach ($row in $netstatRows) {
        if ($row -match '^\s*TCP\s+(\S+)\s+(?:0\.0\.0\.0:0|\[::\]:0)\s+\S+\s+(\d+)\s*$' -and
            [int]$Matches[2] -in $processIds) {
            [ordered]@{ family = $protocol; localAddressWithPort = $Matches[1] }
        }
    }
})
$standalone = [ordered]@{
    source = 'standalone-codex-cli'
    desktopConnection = $false
    blocker = 'Audited Codex CLI 0.153.4 or Node 20+ is unavailable.'
}
$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$cliWrapper = Get-Command codex.ps1 -CommandType ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
function Invoke-ProbeNode([string]$Arguments) {
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $node.Source
    $start.Arguments = $Arguments
    $start.WorkingDirectory = $sourceRoot
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.EnvironmentVariables.Clear()
    $start.EnvironmentVariables['SystemRoot'] = [System.Environment]::GetEnvironmentVariable('SystemRoot')
    $start.EnvironmentVariables['WINDIR'] = $start.EnvironmentVariables['SystemRoot']
    $start.EnvironmentVariables['TEMP'] = $runtimeRoot
    $start.EnvironmentVariables['TMP'] = $runtimeRoot
    $start.EnvironmentVariables['NODE_DISABLE_COMPILE_CACHE'] = '1'
    $child = [System.Diagnostics.Process]::Start($start)
    try {
        $stdOutput = $child.StandardOutput.ReadToEndAsync()
        $stdError = $child.StandardError.ReadToEndAsync()
        if (!$child.WaitForExit(52000) -or $child.ExitCode -ne 0) {
            throw 'The isolated probe runner failed or timed out.'
        }
        $text = $stdOutput.GetAwaiter().GetResult().Trim()
        $null = $stdError.GetAwaiter().GetResult()
        return $text
    } finally {
        if (!$child.HasExited) { $child.Kill() }
        $child.Dispose()
    }
}
if ($node -and $cliWrapper) {
    $cliRoot = Join-Path (Split-Path -Parent $cliWrapper.Source) 'node_modules/@openai/codex'
    $cliManifest = Join-Path $cliRoot 'package.json'
    $cliExe = Join-Path $cliRoot 'node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
    $nodeVersion = Invoke-ProbeNode '--version'
    if (($nodeVersion -match '^v(\d+)\.') -and [int]$Matches[1] -ge 20 -and
        (Test-Path -LiteralPath $cliManifest -PathType Leaf) -and (Test-Path -LiteralPath $cliExe -PathType Leaf)) {
        $cliInfo = Get-Content -Raw -Encoding UTF8 -LiteralPath $cliManifest | ConvertFrom-Json
        if ($cliInfo.name -eq '@openai/codex' -and $cliInfo.version -eq '0.153.4') {
            $probePath = Join-Path $PSScriptRoot 'Probe-Data.mjs'
            $raw = Invoke-ProbeNode ('"{0}" "{1}" "{2}"' -f $probePath, $cliExe, $runtimeRoot)
            $standalone = $raw | ConvertFrom-Json
        }
    }
}
$result = [pscustomobject][ordered]@{
    sampledAt = [DateTimeOffset]::Now.ToString('o')
    package = [ordered]@{
        name = $pkg.Name
        architecture = $pkg.Architecture.ToString()
        version = $pkg.Version.ToString()
        family = $pkg.PackageFamilyName
        applications = $appEntries
        extensionRegistrations = $extensions
        additionalDesktopPackages = $otherPackage
    }
    publicDesktop = [ordered]@{
        startEntries = $startApps
        processImageCounts = @($processes | Group-Object -Property Name | ForEach-Object { [ordered]@{ image = $_.Name; count = $_.Count } })
        knownProcessCount = $processIds.Count
        tcpListeners = $listeners
        accessibleDesktopAppServerEstablished = $false
    }
    standalone = $standalone
}

[IO.Directory]::CreateDirectory($evidenceRoot) | Out-Null
$outputPath = Join-Path $evidenceRoot 'desktop-data.json'
$existingOutput = Get-Item -LiteralPath $outputPath -Force -ErrorAction SilentlyContinue
if ($existingOutput -and ($existingOutput.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Linked evidence file: $outputPath"
}
[IO.File]::WriteAllText($outputPath, ($result | ConvertTo-Json -Depth 12) + [Environment]::NewLine, $utf8)
$result
