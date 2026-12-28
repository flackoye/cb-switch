# Build CB Switch into .\bin (or custom -OutDir) using Windows built-in .NET Framework csc.exe
param(
    [string]$OutDir = (Join-Path $PSScriptRoot "bin")
)
$ErrorActionPreference = "Stop"

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$wpf = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF"
if (!(Test-Path -LiteralPath $csc)) {
    throw "csc.exe not found at $csc (.NET Framework 4.x required)."
}

New-Item -ItemType Directory -Force -Path $OutDir, (Join-Path $OutDir "icons") | Out-Null

foreach ($f in @("buddy.cjs","migration.cjs","stability.cjs","terminal.cjs","account-health.cjs","screen.cjs","update.cjs","cb_motion.cjs","preferences.cjs","files.cjs","identity.cjs","profile-store.cjs","signin-log.cjs","cli-auth-log.cjs","workbuddy.cjs","status.cjs","cb_balance.py","cb_watch.pyw","cb_toast.ps1","shortcut.ps1","cb_tray.cs","cbpick.cmd","codebuddy.cmd")) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "src\$f") -Destination (Join-Path $OutDir $f) -Force
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "icons\buddy-ribbon-v1.ico") -Destination (Join-Path $OutDir "icons\buddy-ribbon-v1.ico") -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "icons\buddy-ribbon-v1-256.png") -Destination (Join-Path $OutDir "icons\buddy-ribbon-v1-256.png") -Force

Copy-Item -LiteralPath "$PSScriptRoot\vendor\workbuddy" -Destination $OutDir -Recurse -Force

$exe = Join-Path $OutDir "cb_tray.exe"
$src = Join-Path $OutDir "cb_tray.cs"
$ico = Join-Path $OutDir "icons\buddy-ribbon-v1.ico"

& $csc /nologo /target:winexe /optimize+ /utf8output `
    /out:"$exe" `
    /win32icon:"$ico" `
    /lib:"$wpf" `
    /r:PresentationFramework.dll `
    /r:PresentationCore.dll `
    /r:WindowsBase.dll `
    /r:System.Xaml.dll `
    /r:System.Windows.Forms.dll `
    /r:System.Drawing.dll `
    /r:System.Web.Extensions.dll `
    "$src"

if ($LASTEXITCODE -ne 0) {
    throw "cb_tray.exe compile failed (exit $LASTEXITCODE)."
}

Write-Host "Build complete -> $OutDir"
