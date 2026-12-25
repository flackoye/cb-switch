# One-click installer for CB Switch (Windows 10/11)
# Safe & idempotent: never overwrites existing profiles.json or config.json.
param(
    [switch]$NoPath,
    [switch]$NoShortcut,
    [switch]$NoAutostart,
    [switch]$NoLaunch,
    [string]$InstallDir = $PSScriptRoot
)
$ErrorActionPreference = "Stop"

Write-Host "`n=== CB Switch Installer ===" -ForegroundColor Cyan

# 1. Check prerequisites (friendly warnings, never auto-install bloat)
$hasNode = $null -ne (Get-Command node -ErrorAction SilentlyContinue)
$hasPy   = $null -ne (Get-Command python -ErrorAction SilentlyContinue)
if (-not $hasNode) {
    Write-Host "[!] Node.js not found on PATH. Install Node.js >= 18 to run buddy.cjs (e.g. winget install OpenJS.NodeJS.LTS)." -ForegroundColor Yellow
}
if (-not $hasPy) {
    Write-Host "[i] Python not found on PATH. Account switching works without it; balance query & toast alerts need Python 3.10+." -ForegroundColor DarkGray
}

# 2. Ensure bin\ exists (skip compiling if prebuilt cb_tray.exe is already bundled in bin\)
$binDir = Join-Path $InstallDir "bin"
$trayExe = Join-Path $binDir "cb_tray.exe"
$buddyJs = Join-Path $binDir "buddy.cjs"
if ((Test-Path -LiteralPath $trayExe) -and (Test-Path -LiteralPath $buddyJs)) {
    Write-Host "[OK] Using bundled bin\ files." -ForegroundColor Green
} else {
    $buildScript = Join-Path $PSScriptRoot "build.ps1"
    if (-not (Test-Path -LiteralPath $buildScript)) {
        throw "Neither prebuilt bin\ nor build.ps1 found."
    }
    Write-Host "[..] Building CB Switch into $binDir ..."
    & $buildScript -OutDir $binDir
}

# 3. Initialize profiles.json + first empty profile directory if missing
$profilesPath = Join-Path $InstallDir "profiles.json"
if (-not (Test-Path -LiteralPath $profilesPath)) {
    $defaultDir = Join-Path $InstallDir "default\.codebuddy"
    New-Item -ItemType Directory -Force -Path $defaultDir | Out-Null
    $initJson = @'
{
  "active": "default",
  "profiles": [
    { "id": "default", "name": "default" }
  ]
}
'@
    [System.IO.File]::WriteAllText($profilesPath, $initJson, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "[OK] Created initial profiles.json (profile: default)." -ForegroundColor Green
} else {
    Write-Host "[OK] Kept existing profiles.json." -ForegroundColor Green
}

# 4. Prepend bin\ to User PATH (idempotent)
if (-not $NoPath) {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @()
    if ($userPath) {
        $parts = $userPath.Split(';') | Where-Object { $_ -and $_.TrimEnd('\') -ine $binDir.TrimEnd('\') }
    }
    $newPath = (@($binDir) + $parts) -join ';'
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Write-Host "[OK] Added bin\ to front of User PATH (restart terminals to take effect)." -ForegroundColor Green
}

# 5. Desktop shortcut -> bin\cbpick.cmd
if (-not $NoShortcut) {
    try {
        $desktop = [Environment]::GetFolderPath("Desktop")
        $lnkPath = Join-Path $desktop "CB Switch.lnk"
        $icoPath = Join-Path $binDir "icons\buddy-ribbon-v1.ico"
        $shell = New-Object -ComObject WScript.Shell
        $sc = $shell.CreateShortcut($lnkPath)
        $sc.TargetPath = Join-Path $binDir "cbpick.cmd"
        $sc.WorkingDirectory = $binDir
        if (Test-Path -LiteralPath $icoPath) { $sc.IconLocation = "$icoPath,0" }
        $sc.Description = "CB Switch - CodeBuddy CLI Profile Switcher"
        $sc.Save()
        Write-Host "[OK] Created Desktop shortcut: CB Switch.lnk" -ForegroundColor Green
    } catch {
        Write-Host "[!] Could not create shortcut: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

# 6. Enable tray autostart in HKCU Run
if (-not $NoAutostart -and (Test-Path -LiteralPath $trayExe)) {
    try {
        $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
        Set-ItemProperty -Path $runKey -Name "CBSwitchTray" -Value "`"$trayExe`""
        Write-Host "[OK] Enabled tray autostart (toggle anytime from tray right-click menu)." -ForegroundColor Green
    } catch {
        Write-Host "[!] Could not set autostart: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

# 7. Launch tray app now
if (-not $NoLaunch -and (Test-Path -LiteralPath $trayExe)) {
    try {
        Start-Process -FilePath $trayExe
        Write-Host "[OK] Started cb_tray.exe in system tray." -ForegroundColor Green
    } catch {
        Write-Host "[!] Could not start cb_tray.exe: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

Write-Host "`nDone! Open CB Switch from Desktop, or run 'codebuddy' in a new terminal." -ForegroundColor Cyan
Write-Host "Optional: copy config.example.json to bin\config.json to link workbuddy-auto-signin." -ForegroundColor DarkGray
