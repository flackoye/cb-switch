# One-click installer for CB Switch (Windows 10/11)
# Preserve profiles and user settings. Default to daily sign-in on fresh installs only.
param(
    [string]$MigrationApproval,
    [switch]$NoPath,
    [switch]$NoShortcut,
    [switch]$ReplaceEntrypoints,
    [switch]$NoAutostart,
    [switch]$NoLaunch,
    [switch]$InstallAutoSignin,
    [switch]$ReportSignin,
    [ValidateSet('off','read','auto')][string]$SigninMode,
    [switch]$NoTasks,
    [string]$InstallDir = $PSScriptRoot
)
$ErrorActionPreference = "Stop"
$InstallDir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')

Write-Host "`n=== CB Switch Installer ===" -ForegroundColor Cyan

function Find-PythonExe {
    $cmd = Get-Command python -CommandType Application -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -and $_.Source -notlike "*\WindowsApps\*" -and (Test-Path -LiteralPath $_.Source -PathType Leaf) } |
        Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    foreach ($pat in @(
        "C:\Python3*\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe",
        "C:\Program Files\Python3*\python.exe"
    )) {
        $hit = Get-ChildItem $pat -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
        if ($hit) { return $hit.FullName }
    }
    return $null
}

# 1. Check prerequisites
$hasNode = $null -ne (Get-Command node -CommandType Application -ErrorAction SilentlyContinue)
$pythonExe = Find-PythonExe
$pythonwExe = if ($pythonExe) { Join-Path (Split-Path $pythonExe) "pythonw.exe" } else { $null }
if ($pythonwExe -and -not (Test-Path -LiteralPath $pythonwExe)) { $pythonwExe = $null }

if (-not $hasNode) {
    Write-Host "[!] Node.js not found on PATH. Install Node.js >= 18 (e.g. winget install OpenJS.NodeJS.LTS)." -ForegroundColor Yellow
}
if (-not $pythonExe) {
    Write-Host "[i] Python not found. Core account switching works; balance/auto-signin/toast alerts need Python 3.10+." -ForegroundColor DarkGray
}

# 2. Ensure bin\ exists (skip compiling when prebuilt cb_tray.exe is bundled)
$binDir = Join-Path $InstallDir "bin"
$trayExe = Join-Path $binDir "cb_tray.exe"
$buddyJs = Join-Path $binDir "buddy.cjs"
if (!(Test-Path -LiteralPath "$PSScriptRoot\src\buddy.cjs") -and
    (Test-Path -LiteralPath $trayExe) -and (Test-Path -LiteralPath $buddyJs)) {
    Write-Host "[OK] Using bundled bin\ files." -ForegroundColor Green
} else {
    $buildScript = Join-Path $PSScriptRoot "build.ps1"
    if (-not (Test-Path -LiteralPath $buildScript)) {
        throw "Neither prebuilt bin\ nor build.ps1 found."
    }
    Write-Host "[..] Building CB Switch into $binDir ..."
    & $buildScript -OutDir $binDir
}

# Plan before initializing a profile or changing any system integration.
$profilesPath = Join-Path $InstallDir 'profiles.json'
$cfgPath = Join-Path $binDir 'config.json'
$fresh = !(Test-Path -LiteralPath $profilesPath) -and !(Test-Path -LiteralPath $cfgPath)
if ($fresh -and !$NoTasks -and !$SigninMode) { $SigninMode = 'auto' }
if ($InstallAutoSignin) { $SigninMode = 'auto' }
if (!(Test-Path -LiteralPath $profilesPath)) {
    if (!$fresh) { throw 'Missing profiles.json. Restore it before upgrading.' }
    if (!$hasNode) { throw 'Node.js 18+ required for migration checks.' }
    $migration = Join-Path $binDir 'migration.cjs'
    $auto = [int]($SigninMode -eq 'auto')
    $route = [int](!$NoPath)
    if (!$MigrationApproval) {
        $encoding = [Console]::OutputEncoding
        try {
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
            $raw = & node $migration plan $InstallDir $auto $route
            if ($LASTEXITCODE) { throw 'Migration preflight failed.' }
            $plan = $raw | ConvertFrom-Json
        } finally { [Console]::OutputEncoding = $encoding }
        if ($plan.message) {
            Write-Warning $plan.message
            if ([Console]::IsInputRedirected -or (Read-Host 'Continue with original environment? [y/N]') -ine 'y') {
                throw 'Cancelled before migration.'
            }
        }
        $MigrationApproval = $plan.key
    }
    & node $migration init $InstallDir $auto $route $MigrationApproval
    if ($LASTEXITCODE) { throw 'Migration stopped. Check the original environment and retry.' }
} else {
    if ($MigrationApproval) { throw 'A profile appeared during installation. Retry setup.' }
    Write-Host "[OK] Kept existing profiles.json." -ForegroundColor Green
}
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir "workspace") | Out-Null

# 4. Preserve existing settings on upgrade. NoTasks also suppresses implicit downloads.
$signinResult = 0
$cfg = @{}
if (Test-Path -LiteralPath $cfgPath) {
    $loaded = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($loaded -isnot [PSCustomObject]) { throw 'Invalid config.json; preserved original.' }
    foreach ($p in $loaded.PSObject.Properties) { $cfg[$p.Name] = $p.Value }
}
if ($SigninMode) {
    if ($SigninMode -eq 'auto') {
        Write-Host 'Setting up daily sign-in (00:05), online checks using local login snapshots, and alerts.'
        try {
            if (!$NoTasks) {
                if ($cfg.pythonExe) {
                    $pythonExe = $cfg.pythonExe
                    $pythonwExe = Join-Path (Split-Path $pythonExe) 'pythonw.exe'
                }
                if (!$pythonExe -or !$pythonwExe -or !(Test-Path -LiteralPath $pythonwExe)) { throw 'Python 3.10+ with pythonw required.' }
                & $pythonExe -c 'import sys; sys.exit(sys.version_info < (3,10))'
                if ($LASTEXITCODE) { throw 'Python 3.10+ required.' }
            }
            $autoDir = Join-Path $InstallDir 'workbuddy-auto-signin'
            if ($cfg.autoSigninDir -and $cfg.autoSigninDir -ine $autoDir) {
                if (!(Test-Path -LiteralPath (Join-Path $cfg.autoSigninDir 'signin.py'))) {
                    throw 'Configured signin.py not found. Preserved existing configuration.'
                }
            } else {
                $hashes = @{
                    'signin.py' = '5abd565a00533f6c8b13e80fbb498f0b79437f671945865500a18a694398be9e'
                    'LICENSE' = '10d8eaa57b1d26c6ed73d22b7c75a0f9329b160e4dd5cd538538ea65399d2364'
                }
                $sourceDir = Join-Path $binDir 'workbuddy'
                foreach ($file in $hashes.Keys) {
                    if ((Get-FileHash -LiteralPath (Join-Path $sourceDir $file)).Hash -ne $hashes[$file]) {
                        throw "Bundled component verification failed: $file"
                    }
                }
                New-Item -ItemType Directory -Force -Path $autoDir | Out-Null
                foreach ($file in $hashes.Keys) {
                    Copy-Item -LiteralPath (Join-Path $sourceDir $file) -Destination $autoDir -Force
                }
                $cfg.autoSigninDir = $autoDir
            }
            if ($pythonExe -and !$cfg.pythonExe) { $cfg.pythonExe = $pythonExe }
            if (!$NoTasks) {
                . "$PSScriptRoot\tasks.ps1"
                Set-CBSwitchTasks -BinDir $binDir -Pythonw $pythonwExe -Enable $true
            }
        } catch {
            if ($NoTasks) { throw }
            Write-Warning "Auto-sign-in setup failed. Previous settings kept. $($_.Exception.Message)"
            $signinResult = 10
            if ($_.Exception.Message -like 'Independent task already exists:*') { $signinResult = 12 }
            elseif ($_.Exception.Message -like 'Python 3.10+*') { $signinResult = 13 }
        }
    }
}
if ($SigninMode -and $signinResult -eq 0) {
    $cfg.signinMode = $SigninMode.ToLowerInvariant()
    $tmpCfg = $cfgPath + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    [IO.File]::WriteAllText($tmpCfg, ($cfg | ConvertTo-Json -Depth 32), (New-Object Text.UTF8Encoding($false)))
    if (Test-Path -LiteralPath $cfgPath) { [IO.File]::Replace($tmpCfg,$cfgPath,"$cfgPath.bak") }
    else { [IO.File]::Move($tmpCfg,$cfgPath) }

    if (!$NoTasks -and $SigninMode -eq 'auto') {
        $signinResult = 11
        Write-Host '[OK] Auto-sign-in enabled. Log in first. To disable, open Settings.' -ForegroundColor Green
    } elseif (!$NoTasks -and ($loaded.signinMode -eq 'auto' -or $loaded.autoSigninDir)) {
        . "$PSScriptRoot\tasks.ps1"
        Set-CBSwitchTasks -BinDir $binDir -Pythonw $pythonwExe -Enable $false
    }
}

# 5. Prepend bin\ to User PATH (idempotent)
if (-not $NoPath) {
    if ($hasNode) {
        $check = & node $buddyJs doctor
        if ($LASTEXITCODE -ne 0) { $NoPath = $true }
    } else { $NoPath = $true }
    if ($NoPath) { Write-Warning "Node or official CLI missing. PATH unchanged. Configure codebuddyEntry and rerun setup." }
}
if (-not $NoPath) {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @()
    if ($userPath) {
        $parts = $userPath.Split(';') | Where-Object { $_ -and $_.TrimEnd('\') -ine $binDir.TrimEnd('\') }
    }
    # Keep previously registered 1.4+ launchers on the same installation.
    $entryDir = Join-Path $env:LOCALAPPDATA 'CB-Switch-Entry'
    [IO.Directory]::CreateDirectory($entryDir) | Out-Null
    $pointer = Join-Path $entryDir 'active.json'
    $stage = Join-Path $entryDir ([guid]::NewGuid().ToString('N') + '.tmp')
    [IO.File]::WriteAllText((Join-Path $binDir '.cb-managed'), '1')
    [IO.File]::WriteAllText($stage, (@{bin=$binDir} | ConvertTo-Json -Compress))
    if ([IO.File]::Exists($pointer)) { [IO.File]::Replace($stage,$pointer,($stage + '.bak')); [IO.File]::Delete($stage + '.bak') }
    else { [IO.File]::Move($stage,$pointer) }
    $newPath = (@($binDir) + $parts) -join ';'
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Write-Host "[OK] Added bin\ to front of User PATH (restart terminals to take effect)." -ForegroundColor Green
}

# 6. Desktop shortcut -> bin\cbpick.cmd
if (-not $NoShortcut) {
    try {
        $desktop = [Environment]::GetFolderPath("Desktop")
        $lnkPath = Join-Path $desktop "CB Switch.lnk"
        $icoPath = Join-Path $binDir "icons\buddy-ribbon-v1.ico"
        $shell = New-Object -ComObject WScript.Shell
        $sc = $shell.CreateShortcut($lnkPath)
        $target = Join-Path $binDir "cbpick.cmd"
        if (!$ReplaceEntrypoints -and $sc.TargetPath -and $sc.TargetPath -ine $target) { throw 'Desktop shortcut belongs to another installation.' }
        $sc.TargetPath = $target
        $sc.WorkingDirectory = $binDir
        if (Test-Path -LiteralPath $icoPath) { $sc.IconLocation = "$icoPath,0" }
        $sc.Description = "CB Switch - CodeBuddy CLI Profile Switcher"
        $sc.Save()
        Write-Host "[OK] Created Desktop shortcut: CB Switch.lnk" -ForegroundColor Green
    } catch {
        Write-Host "[!] Could not create shortcut: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

# 7. Enable tray autostart in HKCU Run
if (-not $NoAutostart -and (Test-Path -LiteralPath $trayExe)) {
    try {
        $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
        $old = (Get-ItemProperty -Path $runKey -Name 'CBSwitchTray' -ErrorAction SilentlyContinue).CBSwitchTray
        if (!$ReplaceEntrypoints -and $old -and $old.Trim('"') -ine $trayExe) { throw 'Autostart belongs to another installation.' }
        Set-ItemProperty -Path $runKey -Name "CBSwitchTray" -Value "`"$trayExe`""
        Write-Host "[OK] Enabled tray autostart (toggle anytime from tray right-click menu)." -ForegroundColor Green
    } catch {
        Write-Host "[!] Could not set autostart: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

# 8. Launch tray app now
if (-not $NoLaunch -and (Test-Path -LiteralPath $trayExe)) {
    try {
        Start-Process -FilePath $trayExe
        Write-Host "[OK] Started cb_tray.exe in system tray." -ForegroundColor Green
    } catch {
        Write-Host "[!] Could not start cb_tray.exe: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

Write-Host "CB Switch files installed. Run node bin/buddy.cjs doctor for details." -ForegroundColor Cyan

if ($ReportSignin) { exit $signinResult }
