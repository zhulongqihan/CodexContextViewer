#Requires -Version 7.0
[CmdletBinding(PositionalBinding=$false)]
param([Parameter(ValueFromRemainingArguments)][string[]]$Arguments)

$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$root=Join-Path $ccvRunRoot 'daily'
$active=Join-Path $root 'active-build.txt'
Assert-ViewerDevPath $active
if (!(Test-Path -LiteralPath $active -PathType Leaf)) { throw '尚未激活 Viewer M3。' }
$build=[IO.Path]::GetFullPath((Get-Content -Raw -LiteralPath $active).Trim())
if ((Split-Path -LiteralPath $build) -ine (Join-Path $root 'builds') -or (Split-Path -Leaf $build) -cnotmatch '^\d{8}_\d{9}$') { throw 'Viewer 构建路径不正确。' }
$exe=Join-Path $build 'ccv-host.exe'
Assert-ViewerDevPath $exe
$previous=Use-ViewerDevEnvironment @{}
try {
    & $exe --m3-cli @Arguments
    $code=$LASTEXITCODE
} finally { Restore-ViewerDevEnvironment $previous }
if ($code -ne 0) { exit $code }
