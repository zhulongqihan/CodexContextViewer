#Requires -Version 5.1
param([string]$ViewerCommand)

# The installed root contains only the stable schema-v1 bootstrap and forwarders.
# The active directory supplies the complete behavior, including the controls.
. (Join-Path $PSScriptRoot 'Viewer-Lifecycle.ps1')
if ($ViewerCommand -cnotin $ViewerCommands) { throw 'Invalid Viewer command.' }
$install = Get-ViewerRoot $PSScriptRoot
$state = Read-ViewerState $install
if (!$state) { throw 'Install Viewer first.' }
$version = Get-ViewerVersion $install $state.active -VerifyFiles
$commandScript = Get-ViewerChild $version.path "$ViewerCommand.ps1"
& $commandScript -InstallRoot $install @args
