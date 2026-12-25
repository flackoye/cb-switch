# Uninstall CB Switch integration (keeps your profiles.json and account folders safe!)
$ErrorActionPreference = "Continue"
$binDir = Join-Path $PSScriptRoot "bin"

Stop-Process -Name cb_tray -Force -ErrorAction SilentlyContinue

# Remove HKCU Run autostart
Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "CBSwitchTray" -ErrorAction SilentlyContinue

# Remove bin\ from User PATH
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath) {
    $filtered = $userPath.Split(';') | Where-Object { $_ -and $_.TrimEnd('\') -ine $binDir.TrimEnd('\') }
    [Environment]::SetEnvironmentVariable("Path", ($filtered -join ';'), "User")
}

# Remove Desktop shortcut
$lnkPath = Join-Path ([Environment]::GetFolderPath("Desktop")) "CB Switch.lnk"
if (Test-Path -LiteralPath $lnkPath) { Remove-Item -LiteralPath $lnkPath -Force -ErrorAction SilentlyContinue }

Write-Host "[OK] Uninstalled CB Switch shortcut, PATH entry, and autostart." -ForegroundColor Green
Write-Host "[i] Your profiles.json and account directories were NOT deleted." -ForegroundColor DarkGray
