$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'dev-paths.ps1')
$saved = Use-ViewerDevEnvironment @{}
try {
    & python -X utf8 -I -B (Join-Path $PSScriptRoot 'verify_baseline.py')
    if ($LASTEXITCODE -ne 0) { throw "Baseline verification failed (exit code $LASTEXITCODE)." }
} finally {
    Restore-ViewerDevEnvironment $saved
}
