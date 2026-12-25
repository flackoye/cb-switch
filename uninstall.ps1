# Uninstall CB Switch integration (keeps your profiles.json, config.json, and account folders safe!)
$ErrorActionPreference = "Continue"
$binDir = (Join-Path $PSScriptRoot "bin").TrimEnd('\')
$trayExe = Join-Path $binDir "cb_tray.exe"
$watchPyw = Join-Path $binDir "cb_watch.pyw"

# Stop only cb_tray.exe launched from this installation
Get-Process -Name cb_tray -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and ($_.Path -ieq $trayExe)
} | Stop-Process -Force -ErrorAction SilentlyContinue

# Remove HKCU Run autostart only if it points to this installation
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$runVal = (Get-ItemProperty -Path $runKey -Name "CBSwitchTray" -ErrorAction SilentlyContinue).CBSwitchTray
if ($runVal -and ($runVal -like "*$binDir*")) {
    Remove-ItemProperty -Path $runKey -Name "CBSwitchTray" -ErrorAction SilentlyContinue
}

# Remove CBSwitchAlertWatch task only if it points to this installation
$task = Get-ScheduledTask -TaskName "CBSwitchAlertWatch" -ErrorAction SilentlyContinue
if ($task -and (($task.Actions | ForEach-Object { $_.Arguments }) -join ' ') -like "*$watchPyw*") {
    Unregister-ScheduledTask -TaskName "CBSwitchAlertWatch" -Confirm:$false -ErrorAction SilentlyContinue
}

# Remove bin\ from User PATH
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
        if ($tgt -and ($tgt -like "$binDir\*")) {
            Remove-Item -LiteralPath $lnkPath -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}

Write-Host "[OK] Uninstalled CB Switch shortcut, PATH entry, autostart, and alert task." -ForegroundColor Green
Write-Host "[i] Your profiles.json, config.json, account folders, and workbuddy-auto-signin data were NOT deleted." -ForegroundColor DarkGray
