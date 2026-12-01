#Requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputFile)

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'dev-paths.ps1')
$source = $ccvSourceRoot
$runtime = $ccvRunRoot
$cargoHome = Join-Path $runtime 'm1-cargo'
$cache = Join-Path $cargoHome 'registry\src'
$temp = Join-Path $runtime 'm1-build-tmp'
$output = [IO.Path]::GetFullPath($OutputFile)
if (!$output.StartsWith((Join-Path $runtime 'Release\'), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Notice output must be inside the Viewer release evidence directory.'
}
foreach ($path in @($cache,$temp,$output)) { Assert-ViewerDevPath $path }

$toolchain = Get-ViewerDevRustTools
$saved = Use-ViewerDevEnvironment @{ CARGO_HOME=$cargoHome; RUSTC=$toolchain.Rustc; TEMP=$temp; TMP=$temp }
try {
    $metadata = & $toolchain.Cargo metadata --manifest-path (Join-Path $source 'src-tauri\Cargo.toml') --format-version 1 --offline --locked --filter-platform x86_64-pc-windows-msvc
    if ($LASTEXITCODE) { throw 'Cannot obtain the locked Windows package inventory.' }
} finally {
    Restore-ViewerDevEnvironment $saved
}
$packages = (($metadata -join "`n") | ConvertFrom-Json).packages | Where-Object source | Sort-Object name,version
if (!$packages.Count) { throw 'Third-party package inventory is empty.' }
$texts = [ordered]@{}
$lines = [Collections.Generic.List[string]]::new()
$lines.Add('Codex Context Viewer - third-party notices')
$lines.Add('Cargo dependencies resolved for Windows x64, including build dependencies. Each source link identifies the exact distributed crate version.')
$lines.Add('WebView2 Runtime is installed separately by Microsoft. Codex is installed separately by OpenAI.')
$lines.Add('')
foreach ($pkg in $packages) {
    $name = "$($pkg.name) $($pkg.version)"
    $directory = Split-Path -LiteralPath $pkg.manifest_path
    Assert-ViewerDevPath $directory
    if (!$directory.StartsWith(($cache + '\'), [StringComparison]::OrdinalIgnoreCase) -or !$pkg.license) {
        throw "Missing registry license metadata for $name"
    }
    $lines.Add("$name - $($pkg.license)")
    $lines.Add("  Source: https://static.crates.io/crates/$($pkg.name)/$($pkg.name)-$($pkg.version).crate")
    if ($pkg.repository) { $lines.Add("  Upstream: $($pkg.repository)") }
    $files = Get-ChildItem -LiteralPath $directory -File | Where-Object Name -Match '^(LICENSE|LICENCE|COPYING|NOTICE|COPYRIGHT)($|[-_.])' | Sort-Object Name
    if ($pkg.license_file) {
        $declared = [IO.Path]::GetFullPath((Join-Path $directory $pkg.license_file))
        if (!$declared.StartsWith(($directory + '\'), [StringComparison]::OrdinalIgnoreCase)) { throw 'License file is outside its package.' }
        $files = @($files) + @(Get-Item -LiteralPath $declared)
    }
    foreach ($file in ($files | Sort-Object FullName -Unique)) {
        Assert-ViewerDevPath $file.FullName
        $stamp = (Get-FileHash -LiteralPath $file.FullName).Hash
        if (!$texts.Contains($stamp)) {
            $texts[$stamp] = @{ id = $texts.Count + 1; content = [IO.File]::ReadAllText($file.FullName) }
        }
        $lines.Add("  $($file.Name) is reproduced under notice $($texts[$stamp].id).")
    }
    if (!$files) { $lines.Add('  See the exact source and upstream links for notices associated with this crate.') }
    $lines.Add('')
}
foreach ($notice in $texts.Values) {
    $lines.Add("--- Notice $($notice.id) ---")
    $lines.Add($notice.content)
}
[IO.File]::WriteAllLines($output, $lines, [Text.UTF8Encoding]::new($false))
