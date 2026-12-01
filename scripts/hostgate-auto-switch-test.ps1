#Requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$RunRoot)

$ErrorActionPreference = 'Stop'
$switch = Join-Path $PSScriptRoot 'hostgate-auto-switch.ps1'
if (!(Test-Path -LiteralPath $switch -PathType Leaf)) { throw 'The exact-target switch driver is missing.' }
$result = & $switch -Mode SelfTest -RunRoot $RunRoot
if (!$result.passed -or $result.cases -lt 8) { throw 'The exact-target switch guards were not verified.' }
$result | ConvertTo-Json -Depth 4
