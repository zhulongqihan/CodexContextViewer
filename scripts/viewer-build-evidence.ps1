#Requires -Version 7.0

function Get-ViewerSourceSha([string]$Source) {
    $files=[Collections.Generic.List[string]]::new()
    $sources = @('collectors','design','identity','m1-view','scripts','spike','tests','src-tauri/src','src-tauri/capabilities','src-tauri/icons','docs/assets')
    foreach($relative in $sources){
        $root=Join-Path $Source $relative
        if(Test-Path -LiteralPath $root -PathType Container){
            foreach($file in (Get-ChildItem -LiteralPath $root -File -Recurse)){
                $fromRoot = [IO.Path]::GetRelativePath($root,$file.FullName)
                if ($fromRoot -match '(^|[\\/])(target|node_modules|bin|obj|__pycache__|\.cache)([\\/]|$)' -or
                    $file.Extension -in @('.exe','.dll','.pdb','.zip','.log','.pyc','.tmp')) { continue }
                if($file.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'A Viewer source asset is a reparse point.'}
                $files.Add($file.FullName)
            }
        }
    }
    $topLevel = @('.gitattributes','.gitignore','LICENSE','README.md','README.en.md','docs/使用指南.md','docs/Release-Notes-0.2.0.md','docs/Release-Notes-0.3.0.md','docs/Release-Notes-0.3.1.md','docs/M3-实现与验收.md',
        'src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/tauri.conf.json','src-tauri/build.rs','src-tauri/build.ps1','src-tauri/test-real-placement.ps1')
    foreach($relative in $topLevel){
        $file=Join-Path $Source $relative
        if(Test-Path -LiteralPath $file -PathType Leaf){$files.Add($file)}
    }
    $orderedFiles = $files.ToArray()
    [Array]::Sort($orderedFiles,[StringComparer]::Ordinal)
    $hashes=foreach($file in $orderedFiles){
        ([IO.Path]::GetRelativePath($Source,$file).Replace('\','/')) + '=' + (Get-FileHash -LiteralPath $file).Hash
    }
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($hashes -join "`n"))))
}

function Get-ViewerBuildEvidence([string]$Directory,[string]$Source) {
    $paths=[ordered]@{
        executableSha256='ccv-host.exe'
        identitySha256='ContextViewer.Identity.exe'
        nativeSha256='ContextViewer.Identity.Native.dll'
    }
    $record=[ordered]@{directory=$Directory;sourceSha256=(Get-ViewerSourceSha $Source)}
    foreach($field in $paths.Keys){
        $file=Get-Item -LiteralPath (Join-Path $Directory $paths[$field]) -Force
        if($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid staged Viewer asset.'}
        $record[$field]=(Get-FileHash -LiteralPath $file.FullName).Hash
    }
    $record
}

function Confirm-ViewerBuildEvidence([string]$Directory,[string]$Source) {
    $file=Get-Item -LiteralPath (Join-Path $Directory 'viewer-build-evidence.json') -Force
    if($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid staged Viewer build evidence.'}
    $saved=Get-Content -LiteralPath $file.FullName -Raw|ConvertFrom-Json -AsHashtable
    $current=Get-ViewerBuildEvidence $Directory $Source
    foreach($key in @('sourceSha256','executableSha256','identitySha256','nativeSha256')){
        if(!$saved[$key] -or $saved[$key] -cne $current[$key]){throw "The staged Viewer build no longer matches $key."}
    }
    $current
}
