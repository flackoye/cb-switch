# Package only files built into a new staging directory.
param([string]$Compiler = "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe")
$ErrorActionPreference = 'Stop'
$iss = Join-Path $PSScriptRoot 'installer.iss'
$version = (Select-String -LiteralPath $iss -Pattern '#define MyAppVersion "([\d.]+)"').Matches[0].Groups[1].Value
if (!$version) { throw 'Missing installer version' }
$output = Join-Path $PSScriptRoot 'Output'
$stage = Join-Path $output ('stage-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage -Force | Out-Null
try {
    & "$PSScriptRoot\build.ps1" -OutDir "$stage\bin"
    foreach ($file in @('install.cmd','install.ps1','uninstall.ps1','tasks.ps1','LICENSE','README.md','config.example.json')) {
        Copy-Item -LiteralPath "$PSScriptRoot\$file" -Destination $stage
    }
    & $Compiler /Q "/DMyDistDir=$stage" $iss
    if ($LASTEXITCODE) { throw "Inno Setup failed ($LASTEXITCODE)" }
    $zip = Join-Path $output "cb-switch-v$version-win-x64.zip"
    Compress-Archive -Path "$stage\*" -DestinationPath $zip -Force
    Get-FileHash -LiteralPath $zip,"$output\CB-Switch-Setup-v$version.exe" | Format-List Path,Hash
} finally {
    if ((Split-Path -Parent $stage) -eq $output -and (Split-Path -Leaf $stage) -match '^stage-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
