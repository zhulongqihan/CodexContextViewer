#Requires -Version 7.0

$ccvSourceRoot = [IO.Path]::GetFullPath((Split-Path -LiteralPath $PSScriptRoot))
$ccvRunRoot = if ($env:CCV_RUN_ROOT) {
    if (![IO.Path]::IsPathFullyQualified($env:CCV_RUN_ROOT)) { throw 'CCV_RUN_ROOT must be an absolute path.' }
    [IO.Path]::GetFullPath($env:CCV_RUN_ROOT)
} else {
    $localData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    if (!$localData) { $localData = [IO.Path]::GetTempPath() }
    Join-Path $localData 'CodexContextViewer-Dev'
}
$ccvRunRoot = [IO.Path]::TrimEndingDirectorySeparator($ccvRunRoot)
if ($ccvRunRoot -eq [IO.Path]::GetPathRoot($ccvRunRoot)) { throw 'Use a dedicated Viewer runtime directory.' }
if ($env:USERPROFILE) {
    $hostStore = [IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.codex'))
    if ($ccvRunRoot -ieq $hostStore -or $ccvRunRoot.StartsWith($hostStore + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The Viewer runtime directory must be outside the host data store.'
    }
}

function Assert-ViewerDevPath([string]$Path) {
    for ($part = [IO.Path]::GetFullPath($Path); $part; $part = Split-Path -LiteralPath $part) {
        $item = Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'A Viewer development path traverses a reparse point.'
        }
    }
}
Assert-ViewerDevPath $ccvSourceRoot
Assert-ViewerDevPath $ccvRunRoot

function Get-ViewerDevEnvironment {
    @{ CCV_SOURCE_ROOT = $ccvSourceRoot; CCV_RUN_ROOT = $ccvRunRoot }
}

function Use-ViewerDevEnvironment([hashtable]$Environment) {
    $values = Get-ViewerDevEnvironment
    foreach ($name in $Environment.Keys) { $values[$name] = $Environment[$name] }
    $previous = @{}
    foreach ($name in $values.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        $value = if ($null -eq $values[$name]) { [NullString]::Value } else { $values[$name] }
        [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
    $previous
}

function Restore-ViewerDevEnvironment([hashtable]$Previous) {
    foreach ($name in $Previous.Keys) {
        $value = if ($null -eq $Previous[$name]) { [NullString]::Value } else { $Previous[$name] }
        [Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
}

function Get-ViewerDevRustTools {
    $rustup = Get-Command rustup.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($rustup) {
        $toolchain = $env:CCV_RUST_TOOLCHAIN ?? 'stable-x86_64-pc-windows-msvc'
        $cargo = & $rustup.Source which --toolchain $toolchain cargo
        if ($LASTEXITCODE -ne 0 -or !$cargo) { throw "Install Rust toolchain $toolchain with rustup first." }
        $bin = Split-Path -LiteralPath $cargo
        return @{ Cargo=$cargo; Rustc=(Join-Path $bin 'rustc.exe'); Rustdoc=(Join-Path $bin 'rustdoc.exe') }
    }
    @{
        Cargo=(Get-Command cargo.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
        Rustc=(Get-Command rustc.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
        Rustdoc=(Get-Command rustdoc.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    }
}

function Get-ViewerDevBrowser {
    $edge = $env:CCV_EDGE_EXE
    if (!$edge) {
        $edge = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA) | Where-Object { $_ } |
            ForEach-Object { Join-Path $_ 'Microsoft/Edge/Application/msedge.exe' } |
            Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    }
    if (!$edge -or !(Test-Path -LiteralPath $edge -PathType Leaf)) { throw 'Install Microsoft Edge or set CCV_EDGE_EXE.' }

    $playwright = $env:CCV_PLAYWRIGHT_MODULE
    if (!$playwright) {
        $candidates = @($ccvSourceRoot, $ccvRunRoot) | ForEach-Object { Join-Path $_ 'node_modules/playwright' }
        $cache = Join-Path $ccvRunRoot 'design-check/npm-cache/_npx'
        if (Test-Path -LiteralPath $cache -PathType Container) {
            $candidates += Get-ChildItem -LiteralPath $cache -Directory | ForEach-Object { Join-Path $_.FullName 'node_modules/playwright' }
        }
        $playwright = $candidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'package.json') -PathType Leaf } | Select-Object -First 1
    }
    if (!$playwright -or !(Test-Path -LiteralPath (Join-Path $playwright 'package.json') -PathType Leaf)) {
        throw 'Install Playwright with npm in the Viewer runtime directory or set CCV_PLAYWRIGHT_MODULE to its package directory.'
    }
    @{ Edge=[IO.Path]::GetFullPath($edge); Playwright=[IO.Path]::GetFullPath($playwright) }
}
