#Requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$BuildDirectory)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$source = $ccvSourceRoot
$runtime = $ccvRunRoot
$version = [version](Get-Content -LiteralPath (Join-Path $source 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
. (Join-Path $PSScriptRoot 'viewer-build-evidence.ps1')
. (Join-Path $PSScriptRoot 'release\package\Viewer-Lifecycle.ps1')
. (Join-Path $PSScriptRoot 'release\build-package.ps1')

$bundle = [IO.Path]::GetFullPath($BuildDirectory)
if ((Split-Path -LiteralPath $bundle) -ine (Join-Path $runtime 'daily\builds') -or (Split-Path -Leaf $bundle) -cnotmatch '^\d{8}_\d{9}$') { throw 'Release requires an exact sealed Viewer candidate.' }
Assert-ViewerPlain $bundle
$stamp = Get-Date -Format 'yyyyMMdd_HHmmssfff'
$attempt = Get-ViewerChild $runtime "Release\$stamp"
if (Test-Path -LiteralPath $attempt) { throw 'Release attempt already exists.' }
[IO.Directory]::CreateDirectory($attempt) | Out-Null
$reportPath = Get-ViewerChild $attempt 'Release.json'
$payload = Get-ViewerChild $attempt 'fixture\final-payload'
$stages = [ordered]@{}
$deferred = [ordered]@{
    separateLocalAccount = @{ status = 'second-layer-pending'; coverage = @('user-level fresh installation on a separate profile','opt-in HKCU startup removal and actual sign-in launch','upgrade, failure rollback, and repeat uninstall on that profile') }
    windowsSandbox = @{ status = 'second-layer-pending'; coverage = @('clean Windows x64 environment', 'WebView2 availability and documented prerequisite flow', 'unprivileged application smoke') }
    spareWindowsHostOrVm = @{ status = 'second-layer-pending'; coverage = @('pristine Store Codex install and additional Store versions', 'machine-state and persistent reboot combinations') }
}
$dailyScript = Join-Path $source 'scripts\start-viewer.ps1'
$dailyBefore = & $dailyScript -Status
$record = [ordered]@{
    suite = 'Release'; sampledAt = [DateTimeOffset]::Now.ToString('o'); status = 'incomplete'; stages = $stages; secondLayer = $deferred
    deferredDesktopStress = @{ status = 'user-deferred'; scope = 'first-layer'; coverage = '20 switches on two authorized Store synthetic windows' }
}

function Invoke-ReleaseStage([string]$Name, [scriptblock]$Run) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    try { $stages[$Name] = @{ status = 'passed'; evidence = (& $Run); elapsedMs = $clock.ElapsedMilliseconds } }
    catch {
        $stages[$Name] = @{ status = 'failed'; error = $_.Exception.Message; elapsedMs = $clock.ElapsedMilliseconds }
        throw
    }
}

function New-ReleaseFixture([string]$Name, [version]$Version, [string]$Channel, [switch]$FailActivation) {
    $folder = Get-ViewerChild $attempt "fixture\$Name"
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    foreach ($asset in $ViewerPackageFiles) {
        Copy-Item -LiteralPath (Get-ViewerChild $payload $asset) -Destination (Get-ViewerChild $folder $asset)
    }
    if ($Name -eq 'prior') {
        $status = Get-ViewerChild $folder 'Status.ps1'
        $original = [IO.File]::ReadAllText($status).TrimEnd()
        $probe = 'param([string]$InstallRoot)' + "`n" + '& {' + "`n" + $original + "`n" +
            '} -InstallRoot $InstallRoot | Add-Member -NotePropertyName controlProbe -NotePropertyValue ''prior-version'' -PassThru'
        [IO.File]::WriteAllText($status, $probe + "`n", [Text.UTF8Encoding]::new($true))
    }
    if ($FailActivation) {
        $failingFile = Get-ViewerChild $folder 'ccv-host.exe'
        # A normal Windows executable returns immediately or rejects the Viewer arguments.
        # This fixture exercises post-stop failure without changing the authentic release.
        Copy-Item -LiteralPath (Join-Path $env:WINDIR 'System32\whoami.exe') -Destination $failingFile -Force
    }
    New-ViewerManifest $folder $Version $Channel
    $archive = Get-ViewerChild $attempt "fixture\$Name.zip"
    $hash = if ($Name -ne 'prior') { Export-ViewerArchive $folder $archive }
    [pscustomobject]@{ root = $folder; id = (Get-ViewerPackage $folder).id; archive = $archive; hash = $hash }
}

function Assert-ViewerAssetPrivacy([string]$File) {
    $latin = [Text.Encoding]::Latin1
    $image = $latin.GetString([IO.File]::ReadAllBytes($File))
    foreach ($directory in @($source,$runtime,$env:USERPROFILE) | Where-Object { $_ }) {
        foreach ($spelling in @($directory,$directory.Replace('\','/')) | Select-Object -Unique) {
            foreach ($encoding in @([Text.Encoding]::UTF8,[Text.Encoding]::Unicode)) {
                $needle = $latin.GetString($encoding.GetBytes($spelling))
                if ($image.IndexOf($needle,[StringComparison]::OrdinalIgnoreCase) -ge 0) {
                    throw ('A release asset embeds an absolute build or user path: ' + (Split-Path -Leaf $File))
                }
            }
        }
    }
}

try {
    Invoke-ReleaseStage 'sealed-win-x64-binaries' {
        $record.build = Confirm-ViewerBuildEvidence $bundle $source
        $signing = [ordered]@{}
        foreach ($asset in $ViewerBinaries) {
            $assetPath = Get-ViewerChild $bundle $asset
            Assert-ViewerAssetPrivacy $assetPath
            if ((Get-ViewerMachine $assetPath) -ne 0x8664) { throw "A sealed binary is not x64: $asset" }
            $signature = Get-AuthenticodeSignature -FilePath $assetPath
            if ($signature.Status -notin @('Valid','NotSigned')) { throw "Invalid Authenticode status: $asset ($($signature.Status))" }
            $signing[$asset] = [string]$signature.Status
        }
        $fileVersion = (Get-Item -LiteralPath (Get-ViewerChild $bundle 'ccv-host.exe')).VersionInfo.ProductVersion
        if ($fileVersion -cne $version.ToString()) { throw 'The sealed executable version differs from the release tag.' }
        $record.applicationVersion = $fileVersion
        $record.signing = @{ status = if (@($signing.Values | Where-Object { $_ -ne 'Valid' }).Count) { 'unavailable-unsigned' } else { 'verified' }; assets = $signing }
        $record.build
    }

    Invoke-ReleaseStage 'release-zip-and-sha256' {
        $record.package = New-ViewerReleasePackage $source $bundle $record.build $payload (Get-ViewerChild $attempt 'dist') $version
        $hash = (Get-FileHash -LiteralPath $record.package.archive -Algorithm SHA256).Hash
        $expected = "$hash *$(Split-Path -Leaf $record.package.archive)"
        if ($hash -cne $record.package.sha256 -or (Get-Content -LiteralPath $record.package.checksums -Raw).Trim() -cne $expected) { throw 'ZIP digest differs from SHA256SUMS.' }
        $record.package
    }

    Invoke-ReleaseStage 'isolated-installed-runtime-windows-powershell' {
        $prior = New-ReleaseFixture 'prior' ([version]'0.2.0') stable
        $preview = New-ReleaseFixture 'preview' ([version]::new($version.Major,$version.Minor,$version.Build + 1)) preview
        $failure = New-ReleaseFixture 'failure' ([version]::new($version.Major,$version.Minor,$version.Build + 2)) stable -FailActivation
        $installRoot = Get-ViewerChild $attempt 'fixture\installation with spaces'
        $testReport = Get-ViewerChild $attempt 'fixture\installed-tests.json'
        $fixtureSpec = Get-ViewerChild $attempt 'fixture\spec.json'
        $authenticPriorRoot = $null
        $authenticPriorVersion = $null
        if ($env:CCV_RELEASE_PRIOR_ARCHIVE -or $env:CCV_RELEASE_PRIOR_SHA256 -or $env:CCV_RELEASE_PRIOR_VERSION) {
            $authenticPriorVersion = if ($env:CCV_RELEASE_PRIOR_VERSION) { $env:CCV_RELEASE_PRIOR_VERSION } else { '0.2.0' }
            if ($authenticPriorVersion -cnotmatch '^\d+\.\d+\.\d+$') {
                throw 'CCV_RELEASE_PRIOR_VERSION must be a stable three-part version.'
            }
            if (!$env:CCV_RELEASE_PRIOR_ARCHIVE -or $env:CCV_RELEASE_PRIOR_SHA256 -cnotmatch '^[A-Fa-f0-9]{64}$') {
                throw 'Set both CCV_RELEASE_PRIOR_ARCHIVE and the published CCV_RELEASE_PRIOR_SHA256.'
            }
            $previousZip = [IO.Path]::GetFullPath($env:CCV_RELEASE_PRIOR_ARCHIVE)
            if (!$previousZip.StartsWith($runtime + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) {
                throw 'Place the trusted previous package in the Viewer runtime directory.'
            }
            Assert-ViewerPlain $previousZip
            $authenticPriorRoot = Get-ViewerChild $attempt 'fixture\published-prior'
            $archivePin = [IO.File]::Open($previousZip,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
            try {
                if ($archivePin.Length -gt 400MB) { throw 'Published previous package exceeds the size limit.' }
                $digest = (Get-FileHash -InputStream $archivePin -Algorithm SHA256).Hash
                if ($digest -ine $env:CCV_RELEASE_PRIOR_SHA256) { throw 'Published previous package SHA256 mismatch.' }
                Expand-Archive -LiteralPath $previousZip -DestinationPath $authenticPriorRoot
            } finally { $archivePin.Dispose() }
            $published = Get-ViewerPackage $authenticPriorRoot
            if ($published.metadata.version -cne $authenticPriorVersion) { throw 'The authenticated package version differs from the expected prior release.' }
            if ([version]$published.metadata.version -ge $version) { throw 'The published package must precede the candidate.' }
            $record.previousPackage = @{version=$published.metadata.version;sha256=$digest;id=$published.id}
        }
        Write-ViewerJson $fixtureSpec @{
            installRoot = $installRoot; payload = $payload; result = $testReport; priorRoot = $prior.root;
            archive = $record.package.archive; sha256 = $record.package.sha256; headId = $record.package.id;
            previewArchive = $preview.archive; previewHash = $preview.hash; failureArchive = $failure.archive; failureHash = $failure.hash; failureId = $failure.id;
            executableSha256 = $record.build.executableSha256; authenticPriorRoot = $authenticPriorRoot; authenticPriorVersion = $authenticPriorVersion
        }
        $windowsPowerShell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $log = Get-ViewerChild $attempt 'fixture\installed-tests.log'
        $saved = Use-ViewerDevEnvironment @{ TEMP=$attempt; TMP=$attempt; CCV_DISABLE_ROLLOUTS='1'; CCV_TEST_CODEX_HOME=$null }
        try {
            & $windowsPowerShell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $source 'scripts\release\verify-installed.ps1') -Spec $fixtureSpec *> $log
            $code = $LASTEXITCODE
        } finally { Restore-ViewerDevEnvironment $saved }
        $record.installed = Read-ViewerJson $testReport
        if ($code -ne 0 -or $record.installed.status -cne 'passed') { throw "Installed fixture failed: $($record.installed.error). See $testReport and $log." }
        if ($authenticPriorRoot -and $record.installed.stages.'published-prior-upgrade-and-rollback'.status -cne 'passed') {
            throw 'The authenticated prior package did not complete its upgrade and rollback fixture.'
        }
        @{ report = $testReport; stages = @($record.installed.stages.PSObject.Properties).Count; installPathHasSpaces = $true; publishedPriorTested = [bool]$authenticPriorRoot }
    }

    Invoke-ReleaseStage 'production-and-compatibility-boundary' {
        $after = & $dailyScript -Status
        if ($dailyBefore.running -ne $after.running -or $dailyBefore.pid -ne $after.pid -or $dailyBefore.ready -ne $after.ready -or $dailyBefore.executable -ine $after.executable) {
            throw 'The package fixture unexpectedly changed the current daily Viewer instance.'
        }
        $store = Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
        $known = [Environment]::OSVersion.Version
        $record.compatibility = @(
            @{ environment = 'local-windows-x64'; os = "$($known.Major).$($known.Minor).$($known.Build)"; osProcessArchitecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString(); viewerLifecycle = 'passed-standalone-portable-fixture'; registerStoreState = 'unchanged'; storeChannel = 'Microsoft Store'; storePackageVersion = $(if($store){$store.Version.ToString()}); actualStoreIntegration = $(if($store){'see-exact-candidate-HostIntegration'}else{'store-package-not-installed'}) }
        )
        @{ priorDailyUnchanged = $true; priorDailyRunning = $after.running; priorDailyReady = $after.ready; cleanAccountOrMachineRequiredFor = @($deferred.Keys); publicFeedConfigured = $false }
    }
    $record.status = 'passed'
} catch {
    $record.status = 'failed'
    $record.error = $_.Exception.Message
} finally { Write-ViewerJson $reportPath $record }
$reportPath
if ($record.status -cne 'passed') { throw "Release failed: $($record.error). See $reportPath." }
