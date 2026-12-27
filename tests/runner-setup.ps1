# This test intentionally changes HKCU on a disposable GitHub-hosted runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Run only on a disposable GitHub-hosted Windows runner'
}
$setup = @(Get-ChildItem .\Output\CB-Switch-Setup-*.exe)
if ($setup.Count -ne 1) { throw 'Expected exactly one installer' }
$base = Join-Path $env:RUNNER_TEMP ('cb-' + [guid]::NewGuid())
$app = Join-Path $base '测试 CB Switch'
$settings = Join-Path $env:USERPROFILE '.codebuddy\settings.json'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$link = Join-Path ([Environment]::GetFolderPath('Desktop')) 'CB Switch.lnk'
$pointer = Join-Path $env:LOCALAPPDATA 'CB-Switch-Entry\active.json'
function Get-Startup { (Get-ItemProperty $runKey -Name CBSwitchTray -ErrorAction SilentlyContinue).CBSwitchTray }
function Get-UserPath { [Environment]::GetEnvironmentVariable('Path','User') }
$before = @((Get-UserPath) -split ';' | Where-Object { $_ }) -join ';'
if ((Get-Startup) -or (Test-Path $link) -or (Test-Path $pointer) -or (Test-Path (Split-Path $settings))) {
    throw 'Runner is not clean'
}
New-Item -ItemType Directory -Path $base,(Split-Path $settings) | Out-Null
[IO.File]::WriteAllText($settings,'{"fixture":true}')
$hash = (Get-FileHash $settings).Hash
function Invoke-SetupTest($exe,$phase,$options) {
    $log = "$base\$phase.log"
    $proc = Start-Process -FilePath $exe -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=""$log"" $options" -Wait -PassThru
    if ($phase -eq 'blocked') {
        if (!$proc.ExitCode -or !(Select-String -LiteralPath $log -SimpleMatch 'CODEBUDDY_CONFIG_DIR') -or (Test-Path "$app\bin") -or (Get-Startup) -or (Test-Path $link)) {
            throw 'Silent Setup did not stop at the migration warning'
        }
    } elseif ($proc.ExitCode) { throw "$phase failed with exit code $($proc.ExitCode)" }
    if ((Get-FileHash $settings).Hash -ne $hash) { throw "$phase changed original settings" }
    Write-Host "$phase exit $($proc.ExitCode)"
}
$options = "/DIR=""$app"" /TASKS=""addtopath,desktopicon,autostart"""
$env:CODEBUDDY_CONFIG_DIR = Split-Path $settings
Invoke-SetupTest $setup[0].FullName blocked $options
Remove-Item Env:CODEBUDDY_CONFIG_DIR
Invoke-SetupTest $setup[0].FullName install $options
$db = "$app\profiles.json"
if ((Get-Content $db -Raw -Encoding UTF8 | ConvertFrom-Json).active -ne 'native') { throw 'Settings not adopted' }
$profileHash = (Get-FileHash $db).Hash
if ((Get-Startup) -ne ('"' + $app + '\bin\cb_tray.exe"')) { throw 'Unexpected startup target' }
if (!(Test-Path $link)) {
    Write-Host "Desktop exists: $(Test-Path (Split-Path $link)); code page: $([Text.Encoding]::Default.CodePage)"
    & "$app\install.ps1" -NoPath -NoLaunch -NoTasks -NoAutostart
    throw "Shortcut missing at $link after EXE installation"
}
$target = (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath
$explorer = (New-Object -ComObject Shell.Application).Namespace((Split-Path $link)).ParseName('CB Switch.lnk').GetLink.Path
Write-Host "Shortcut target: WScript=[$target] Explorer=[$explorer] expected=[$app\bin\cbpick.cmd]"
if ($explorer -ne "$app\bin\cbpick.cmd" -or $target -ne $explorer) { Write-Error 'Wrong shortcut' -ErrorAction Continue }
if ($explorer -ne "$app\bin\cbpick.cmd" -or $target -ne $explorer) { throw 'Shortcut target mismatch' }
if ((Get-UserPath) -split ';' -contains "$app\bin") { throw 'Modified PATH without CLI' }
$stub = "$base\CodeBuddy\node_modules\@tencent-ai\codebuddy-code\bin\codebuddy"
New-Item -ItemType Directory -Path (Split-Path $stub) | Out-Null
[IO.File]::WriteAllText($stub,'console.log("fixture-cli")')
Invoke-SetupTest $setup[0].FullName upgrade $options
if (((Get-UserPath) -split ';')[0] -ne "$app\bin" -or !(Test-Path $pointer)) { throw 'CLI routing failed' }
$oldPath = $env:Path
try {
    $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + (Get-UserPath) + ';' + $oldPath
    if ((Get-Command codebuddy).Source -ne "$app\bin\codebuddy.cmd") { throw 'Unexpected command resolution' }
    $output = & codebuddy --version
    if ($LASTEXITCODE -or $output -notcontains 'fixture-cli') { throw 'CLI forwarding failed' }
} finally { $env:Path = $oldPath }
Invoke-SetupTest "$app\unins000.exe" uninstall ''
if ((Get-Startup) -or (Test-Path $pointer) -or (Test-Path $link) -or (Test-Path "$app\bin\cb_tray.exe") -or (Get-UserPath) -ne $before) { throw 'Incomplete cleanup' }
if ((Get-FileHash $db).Hash -ne $profileHash) { throw 'Profile list changed' }
Write-Host 'PASS silent refusal, adoption, startup, shortcut, CLI routing and uninstall'
