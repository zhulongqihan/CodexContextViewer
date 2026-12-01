#Requires -Version 7.0
[CmdletBinding()]
param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -LiteralPath $PSScriptRoot) 'scripts/dev-paths.ps1')
$run = $ccvRunRoot
$tmp = Join-Path $run 'tmp'
$build = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $run 'build' }
if ($OutputDirectory -and ((Split-Path -LiteralPath $build) -ine (Join-Path $run 'daily\builds') -or (Split-Path -Leaf $build) -cnotmatch '^\d{8}_\d{9}$')) {
    throw 'The staged identity helper must stay in a versioned Viewer build directory.'
}
$output = Join-Path $build 'ContextViewer.Identity.exe'
$nativeOutput = Join-Path $build 'ContextViewer.Identity.Native.dll'
$nativeSource = Join-Path $PSScriptRoot 'NativeSampler.cpp'
$nativeBuild = Join-Path $PSScriptRoot 'build-native.cmd'
$sources = @(Get-ChildItem -LiteralPath $PSScriptRoot -File -Filter '*.cs' | Select-Object -ExpandProperty FullName)
foreach ($path in (@($PSScriptRoot,$tmp,$build,$output,$nativeOutput,$nativeSource,$nativeBuild) + $sources)) { Assert-ViewerDevPath $path }
foreach ($path in @($tmp,$build)) { [IO.Directory]::CreateDirectory($path) | Out-Null }

$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$flags = @('/nologo', '/noconfig', '/platform:x64', '/codepage:65001', '/utf8output', '/optimize+', '/main:ContextViewer.Identity.Program',
    "/out:$output", "/reference:$framework\System.dll", "/reference:$framework\System.Core.dll", "/reference:$framework\System.Web.Extensions.dll")
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (!(Test-Path -LiteralPath $vswhere -PathType Leaf)) { throw 'Visual Studio x64 C++ Build Tools are required.' }
$toolchain = & $vswhere -latest -products '*' -find 'VC\Auxiliary\Build\vcvars64.bat' | Select-Object -First 1
if (!$toolchain -or !(Test-Path -LiteralPath $toolchain -PathType Leaf)) { throw 'Visual Studio x64 C++ Build Tools are required.' }
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
try {
    $env:TEMP = $tmp
    $env:TMP = $tmp
    Push-Location -LiteralPath $tmp
    try {
        & $nativeBuild $toolchain $nativeSource $nativeOutput | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Native UIA build failed.' }
    }
    finally { Pop-Location }
    & (Join-Path $framework 'csc.exe') @flags @sources
    if ($LASTEXITCODE -ne 0) { throw 'Identity helper build failed.' }
}
finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
}
$output
