# Uninstall CB Switch integration (keeps your profiles.json, config.json, and account folders safe!)
$ErrorActionPreference = "Continue"
$binDir = (Join-Path $PSScriptRoot "bin").TrimEnd('\')
$trayExe = Join-Path $binDir "cb_tray.exe"

# Stop only cb_tray.exe launched from this installation
Get-Process -Name cb_tray -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and ($_.Path -ieq $trayExe)
} | Stop-Process -Force -ErrorAction SilentlyContinue

# Remove HKCU Run autostart only if it points to this installation
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$runVal = (Get-ItemProperty -Path $runKey -Name "CBSwitchTray" -ErrorAction SilentlyContinue).CBSwitchTray
if ($runVal -and ($runVal.Trim('"') -ieq $trayExe)) {
    Remove-ItemProperty -Path $runKey -Name "CBSwitchTray" -ErrorAction SilentlyContinue
}

# Only clean tasks owned by this launcher.
. "$PSScriptRoot\tasks.ps1"
try { Set-CBSwitchTasks -BinDir $binDir -Enable $false }
catch { Write-Warning "Task cleanup failed: $($_.Exception.Message)" }

# Remove bin\ from User PATH
$pointer = Join-Path $env:LOCALAPPDATA 'CB-Switch-Entry\active.json'
if (Test-Path -LiteralPath $pointer) {
    try {
        if (([IO.File]::ReadAllText($pointer) | ConvertFrom-Json).bin -ieq $binDir) {
            Remove-Item -LiteralPath $pointer
        }
    } catch { Write-Warning "Could not verify CB Switch entry ownership." }
}
Remove-Item -LiteralPath (Join-Path $binDir '.cb-managed') -ErrorAction SilentlyContinue
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath) {
    $filtered = $userPath.Split(';') | Where-Object { $_ -and $_.TrimEnd('\') -ine $binDir }
    [Environment]::SetEnvironmentVariable("Path", ($filtered -join ';'), "User")
}

# Remove Desktop shortcut only if it points to this installation
$lnkPath = Join-Path ([Environment]::GetFolderPath("Desktop")) "CB Switch.lnk"
if (Test-Path -LiteralPath $lnkPath) {
    try {
        $shell = New-Object -ComObject WScript.Shell
        $tgt = $shell.CreateShortcut($lnkPath).TargetPath
        if ($tgt -and ($tgt -ieq (Join-Path $binDir 'cbpick.cmd'))) {
            Remove-Item -LiteralPath $lnkPath -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}

Write-Host "[OK] Uninstalled CB Switch shortcut, PATH entry, autostart, and alert task." -ForegroundColor Green
Write-Host "[i] Your profiles.json, config.json, account folders, and workbuddy-auto-signin data were NOT deleted." -ForegroundColor DarkGray
