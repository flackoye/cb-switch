# One-click installer for CB Switch (Windows 10/11)
# Safe & idempotent: never overwrites existing profiles.json, config.json, or accounts\.
param(
    [switch]$NoPath,
    [switch]$NoShortcut,
    [switch]$NoAutostart,
    [switch]$NoLaunch,
    [switch]$InstallAutoSignin,
    [switch]$NoTasks,
    [string]$InstallDir = $PSScriptRoot
)
$ErrorActionPreference = "Stop"

Write-Host "`n=== CB Switch Installer ===" -ForegroundColor Cyan

function Find-PythonExe {
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) { return $cmd.Source }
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
$hasNode = $null -ne (Get-Command node -ErrorAction SilentlyContinue)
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

# 3. Initialize profiles.json + default isolated folder if missing
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir "workspace") | Out-Null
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

# 4. Optional: fetch latest 88lin/workbuddy-auto-signin (MIT) from official GitHub
$resolvedAutoSignin = $null
if ($InstallAutoSignin) {
    $parentDir = Split-Path -Parent $InstallDir
    $siblingDir = if ($parentDir) { Join-Path $parentDir "workbuddy-auto-signin" } else { $null }
    if ($siblingDir -and (Test-Path -LiteralPath (Join-Path $siblingDir "signin.py"))) {
        $resolvedAutoSignin = $siblingDir
        Write-Host "[OK] Found existing workbuddy-auto-signin at $siblingDir (kept untouched)." -ForegroundColor Green
    } else {
        $autoDir = Join-Path $InstallDir "workbuddy-auto-signin"
        $zipUrls = @(
            "https://codeload.github.com/88lin/workbuddy-auto-signin/zip/refs/heads/main",
            "https://github.com/88lin/workbuddy-auto-signin/archive/refs/heads/main.zip"
        )
        $upstreamFiles = @("signin.py", "LICENSE", "install-windows.ps1", "uninstall-windows.ps1", ".env.example")
        $tmpAuto = Join-Path $env:TEMP ("cb-autosignin-" + [Guid]::NewGuid().ToString("N"))
        $downloadedOk = $false
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            New-Item -ItemType Directory -Force -Path $tmpAuto | Out-Null
            $upZip = Join-Path $tmpAuto "upstream.zip"
            Write-Host "[..] Downloading latest 88lin/workbuddy-auto-signin (MIT) from GitHub ..." -ForegroundColor Cyan
            $lastErr = $null
            foreach ($u in $zipUrls) {
                try {
                    Invoke-WebRequest -Uri $u -OutFile $upZip -UseBasicParsing -TimeoutSec 35
                    if ((Test-Path -LiteralPath $upZip) -and (Get-Item -LiteralPath $upZip).Length -gt 10240) {
                        $lastErr = $null
                        break
                    }
                } catch {
                    $lastErr = $_
                    Start-Sleep -Milliseconds 600
                }
            }
            if ($lastErr) { throw $lastErr.Exception }
            $exDir = Join-Path $tmpAuto "extracted"
            Expand-Archive -Path $upZip -DestinationPath $exDir -Force
            $inner = Get-ChildItem -LiteralPath $exDir -Directory | Select-Object -First 1
            if (-not $inner -or -not (Test-Path -LiteralPath (Join-Path $inner.FullName "signin.py"))) {
                throw "Downloaded archive did not contain signin.py."
            }
            New-Item -ItemType Directory -Force -Path $autoDir | Out-Null
            foreach ($uf in $upstreamFiles) {
                $srcF = Join-Path $inner.FullName $uf
                if (Test-Path -LiteralPath $srcF) {
                    Copy-Item -LiteralPath $srcF -Destination (Join-Path $autoDir $uf) -Force
                }
            }
            if ((Test-Path -LiteralPath (Join-Path $autoDir "signin.py")) -and (Test-Path -LiteralPath (Join-Path $autoDir "LICENSE"))) {
                $resolvedAutoSignin = $autoDir
                $downloadedOk = $true
                Write-Host "[OK] Downloaded workbuddy-auto-signin -> $autoDir (MIT LICENSE preserved)." -ForegroundColor Green
            } else {
                throw "Missing signin.py or LICENSE after extraction."
            }
        } catch {
            Write-Host "[!] Could not download workbuddy-auto-signin: $($_.Exception.Message)" -ForegroundColor Yellow
            Write-Host "    CB Switch still works standalone. You can re-run install.ps1 -InstallAutoSignin later." -ForegroundColor DarkGray
        } finally {
            Remove-Item -LiteralPath $tmpAuto -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    if ($resolvedAutoSignin) {
        # Write bin\config.json so buddy.cjs / cb_balance.py / cb_tray.exe locate autoSigninDir automatically
        $cfgPath = Join-Path $binDir "config.json"
        $cfgObj = @{}
        if (Test-Path -LiteralPath $cfgPath) {
            try {
                $loaded = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
                foreach ($p in $loaded.PSObject.Properties) { $cfgObj[$p.Name] = $p.Value }
            } catch { throw "Cannot read config.json. Existing file kept. $($_.Exception.Message)" }
        }
        $cfgObj["signinMode"] = "auto"
        $cfgObj["autoSigninDir"] = $resolvedAutoSignin
        if ($pythonExe -and -not $cfgObj["pythonExe"]) { $cfgObj["pythonExe"] = $pythonExe }
        $cfgJson = $cfgObj | ConvertTo-Json -Depth 4
        [System.IO.File]::WriteAllText($cfgPath, $cfgJson, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "[OK] Linked autoSigninDir in bin\config.json." -ForegroundColor Green

        # Register upstream check-in tasks + CB Switch alert guard task
        if (-not $NoTasks -and $pythonwExe) {
            $upInstaller = Join-Path $resolvedAutoSignin "install-windows.ps1"
            if (Test-Path -LiteralPath $upInstaller) {
                try {
                    Write-Host "[..] Registering workbuddy-auto-signin scheduled tasks ..." -ForegroundColor Cyan
                    & powershell -NoProfile -ExecutionPolicy Bypass -File $upInstaller
                } catch {
                    Write-Host "[!] Upstream task setup skipped: $($_.Exception.Message)" -ForegroundColor Yellow
                }
            }
            $watchPyw = Join-Path $binDir "cb_watch.pyw"
            if (Test-Path -LiteralPath $watchPyw) {
                try {
                    $userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
                    $principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited -ErrorAction Stop
                    $act = New-ScheduledTaskAction -Execute $pythonwExe -Argument "`"$watchPyw`"" -ErrorAction Stop
                    $triggers = @()
                    foreach ($hh in @("00:15","01:10","05:10","09:10","13:10","17:10","21:10")) {
                        $triggers += New-ScheduledTaskTrigger -Daily -At $hh -ErrorAction Stop
                    }
                    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -Hidden -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -ErrorAction Stop
                    Register-ScheduledTask -TaskName "CBSwitchAlertWatch" -TaskPath "\" -Action $act -Trigger $triggers -Settings $settings -Principal $principal -Description "CB Switch local toast alert watcher (zero network)" -Force -ErrorAction Stop | Out-Null
                    Write-Host "[OK] Registered CBSwitchAlertWatch toast alert task." -ForegroundColor Green
                } catch {
                    Write-Host "[!] CBSwitchAlertWatch task skipped: $($_.Exception.Message)" -ForegroundColor Yellow
                }
            }
        } elseif (-not $NoTasks -and -not $pythonwExe) {
            Write-Host "[i] Install Python 3.10+, then run workbuddy-auto-signin\install-windows.ps1 to enable daily auto-checkin." -ForegroundColor Yellow
        }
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

# 7. Enable tray autostart in HKCU Run
if (-not $NoAutostart -and (Test-Path -LiteralPath $trayExe)) {
    try {
        $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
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

Write-Host "`nDone! Open CB Switch from Desktop, or run 'codebuddy' in a new terminal." -ForegroundColor Cyan
