#Requires -Version 7.0

function Get-ViewerMachine([string]$Path) {
    $inputFile = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($inputFile.ReadUInt16() -ne 0x5A4D) { throw 'Expected a Windows PE binary.' }
        $inputFile.BaseStream.Position = 0x3C
        $peHeader = $inputFile.ReadUInt32()
        $inputFile.BaseStream.Position = $peHeader
        if ($inputFile.ReadUInt32() -ne 0x4550) { throw 'Invalid Windows PE signature.' }
        $inputFile.ReadUInt16()
    } finally { $inputFile.Dispose() }
}

function New-ViewerManifest([string]$Path, [version]$Version, [string]$Channel) {
    if ($Version.Build -lt 0 -or $Version.Revision -ne -1 -or $Channel -cnotin @('stable','preview')) { throw 'Use a three-part Viewer version and channel.' }
    $assets = foreach ($name in $ViewerPackageFiles) {
        $asset = Get-ViewerChild $Path $name
        [ordered]@{ name = $name; sha256 = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash }
    }
    Write-ViewerJson (Get-ViewerChild $Path 'package.json') ([ordered]@{ schema = 1; product = $ViewerProduct; architecture = 'windows-x64'; version = $Version.ToString(); channel = $Channel; files = @($assets) })
}

function Export-ViewerArchive([string]$Path, [string]$Archive) {
    $output = [IO.File]::Open($Archive, [IO.FileMode]::CreateNew)
    try {
        $zip = [IO.Compression.ZipArchive]::new($output, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($name in $ViewerPackageFiles + @('package.json')) {
                $entry = $zip.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
                $stream = [IO.File]::OpenRead((Get-ViewerChild $Path $name))
                $entryStream = $entry.Open()
                try { $stream.CopyTo($entryStream) } finally { $stream.Dispose(); $entryStream.Dispose() }
            }
        } finally { $zip.Dispose() }
    } finally { $output.Dispose() }
    (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash
}

function New-ViewerReleasePackage([string]$Source, [string]$Build, $Evidence, [string]$Payload, [string]$Dist, [version]$Version) {
    foreach ($location in @($Payload,$Dist)) { Assert-ViewerPlain $location; [IO.Directory]::CreateDirectory($location) | Out-Null }
    foreach ($name in $ViewerBinaries) {
        $asset = Get-ViewerChild $Build $name
        if ((Get-ViewerMachine $asset) -ne 0x8664) { throw "Non-x64 binary: $name" }
        Copy-Item -LiteralPath $asset -Destination (Get-ViewerChild $Payload $name)
    }
    foreach ($name in $ViewerControls + @('Install.ps1','Install.cmd')) {
        Copy-Item -LiteralPath (Get-ViewerChild $Source "scripts\release\package\$name") -Destination (Get-ViewerChild $Payload $name)
    }
    Copy-Item -LiteralPath (Get-ViewerChild $Source 'docs\使用指南.md') -Destination (Get-ViewerChild $Payload 'User-Guide.md')
    Copy-Item -LiteralPath (Get-ViewerChild $Source "docs\Release-Notes-$Version.md") -Destination (Get-ViewerChild $Payload 'Release-Notes.md')
    $notices = Get-ViewerChild $Payload 'Third-Party-Notices.txt'
    & (Join-Path $Source 'scripts\release\New-ThirdPartyNotices.ps1') -OutputFile $notices | Out-Null
    $license = [IO.File]::ReadAllText((Get-ViewerChild $Source 'LICENSE')).TrimEnd()
    [IO.File]::WriteAllText($notices, "$license`n`n" + [IO.File]::ReadAllText($notices), [Text.UTF8Encoding]::new($false))
    $record = [ordered]@{ version = $Version.ToString() }
    foreach ($field in @('sourceSha256','executableSha256','identitySha256','nativeSha256')) { $record[$field] = $Evidence[$field] }
    Write-ViewerJson (Get-ViewerChild $Payload 'build.json') $record
    New-ViewerManifest $Payload $Version 'stable'
    $package = Get-ViewerPackage $Payload
    $expected = @($Evidence.executableSha256, $Evidence.identitySha256, $Evidence.nativeSha256)
    for ($i = 0; $i -lt $ViewerBinaries.Count; $i++) {
        $name = $ViewerBinaries[$i]
        $asset = @($package.metadata.files | Where-Object name -CEQ $name)[0]
        if ($asset.sha256 -cne $expected[$i]) { throw "Packaged asset differs from sealed build: $name" }
    }
    $nameOfArchive = "CodexContextViewer-$Version-windows-x64.zip"
    $archive = Get-ViewerChild $Dist $nameOfArchive
    $hash = Export-ViewerArchive $Payload $archive
    $checksum = Get-ViewerChild $Dist 'SHA256SUMS.txt'
    [IO.File]::WriteAllText($checksum, "$hash *$nameOfArchive`n", [Text.Encoding]::ASCII)
    [pscustomobject]@{ archive = $archive; sha256 = $hash; checksums = $checksum; id = $package.id; architecture = 'windows-x64'; version = $Version.ToString() }
}
