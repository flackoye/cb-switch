# Exercise packaged files and mock all Task Scheduler calls.

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$temp = [IO.Path]::GetTempPath()
$sandbox = Join-Path $temp ('cb-install-test-' + [guid]::NewGuid().ToString('N'))
$flags = @{ NoPath=$true; NoShortcut=$true; NoLaunch=$true; NoAutostart=$true; NoTasks=$true }
$root = Join-Path $sandbox 'app'
$testKeys = @('USERPROFILE','LOCALAPPDATA','APPDATA','CODEBUDDY_CONFIG_DIR','WORKBUDDY_CONFIG_DIR','CODEBUDDY_API_KEY','CODEBUDDY_AUTH_TOKEN','WORKBUDDY_API_KEY','WORKBUDDY_AUTH_TOKEN')
$savedEnv = @{}
foreach ($key in $testKeys) { $savedEnv[$key] = [Environment]::GetEnvironmentVariable($key) }
try {
    foreach ($key in $testKeys) { [Environment]::SetEnvironmentVariable($key,$null,'Process') }
    $env:USERPROFILE = Join-Path $sandbox 'fixture-user'
    $env:APPDATA = Join-Path $env:USERPROFILE 'AppData\Roaming'
    $env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'AppData\Local'
    New-Item -ItemType Directory -Path $root | Out-Null
    Copy-Item -LiteralPath "$repo\dist\bin" -Destination $root -Recurse
    Copy-Item -LiteralPath "$repo\install.ps1","$repo\tasks.ps1" -Destination $root
    & "$root\install.ps1" @flags -SigninMode off
    $cfg = "$root\bin\config.json"
    $profiles = "$root\profiles.json"
    $original = (Get-FileHash -LiteralPath $profiles).Hash
    & "$root\install.ps1" @flags -SigninMode read
    if ((Get-Content -LiteralPath $cfg -Raw | ConvertFrom-Json).signinMode -ne 'read') { throw 'Mode transition failed' }
    if ((Get-FileHash -LiteralPath $profiles).Hash -ne $original) { throw 'Profile overwritten' }
    [IO.File]::WriteAllText($cfg, '{broken')
    $failed = $false
    try { & "$root\install.ps1" @flags -SigninMode off } catch { $failed = $true }
    if (!$failed -or [IO.File]::ReadAllText($cfg) -ne '{broken') { throw 'Damaged config not preserved' }

    $fakeTasks = @{}
    $fakeTasks.WorkBuddyAutoSignin = [PSCustomObject]@{TaskName='WorkBuddyAutoSignin'; Actions=@([PSCustomObject]@{Arguments='external'})}
    function Get-ScheduledTask { $fakeTasks.Values }
    function New-ScheduledTaskPrincipal { 'principal' }
    function New-ScheduledTaskSettingsSet { 'settings' }
    function New-ScheduledTaskAction { param($Execute,$Argument) [PSCustomObject]@{Arguments=$Argument} }
    function New-ScheduledTaskTrigger { 'time' }
    function Register-ScheduledTask {
        param($TaskName,$Action,[switch]$Force)
        if ($fakeTasks.ContainsKey($TaskName) -and !$Force) { throw 'Collision' }
        $fakeTasks[$TaskName] = [PSCustomObject]@{TaskName=$TaskName; Actions=@($Action)}
    }
    function Unregister-ScheduledTask { param($TaskName) $fakeTasks.Remove($TaskName) }
    . "$root\tasks.ps1"
    $blocked=$false
    try { Set-CBSwitchTasks -BinDir "$root\bin" -Pythonw 'fake.exe' -Enable $true }
    catch { if ($_.Exception.Message -notlike 'Independent task*') { throw }; $blocked=$true }
    if (!$blocked -or $fakeTasks.Count -ne 1) { throw 'Task collision was not blocked' }
    Set-CBSwitchTasks -BinDir "$root\bin" -Enable $false
    if ($fakeTasks.Count -ne 1 -or $fakeTasks.WorkBuddyAutoSignin.Actions.Arguments -ne 'external') { throw 'Independent task changed' }
    $fakeTasks.Clear()
    Set-CBSwitchTasks -BinDir "$root\bin" -Pythonw 'fake.exe' -Enable $true
    if ($fakeTasks.Count -ne 3) { throw 'Registration failed' }
    Set-CBSwitchTasks -BinDir "$root\bin" -Enable $false
    if ($fakeTasks.Count) { throw 'Cleanup failed' }

    function Test-FreshSetup {
        param($Folder,[switch]$Skip)
        $dest=Join-Path $root ('case-'+$Folder)
        New-Item -ItemType Directory -Path $dest | Out-Null
        Copy-Item -LiteralPath "$repo\dist\bin" -Destination $dest -Recurse
        $argsSetup=@{NoPath=$true;NoShortcut=$true;NoLaunch=$true;NoAutostart=$true;InstallDir=$dest;ReportSignin=$true}
        if ($Skip) { $argsSetup.SigninMode='off' }
        & "$root\install.ps1" @argsSetup
        $file=Join-Path $dest 'bin\config.json'
        if ($Skip) {
            if ($LASTEXITCODE -ne 0 -or $fakeTasks.Count -or (Get-Content $file -Raw | ConvertFrom-Json).signinMode -ne 'off') { throw 'Opt-out failed' }
            $argsSetup.Remove('SigninMode')
            & "$root\install.ps1" @argsSetup
            if ($LASTEXITCODE -ne 0 -or $fakeTasks.Count -or (Get-Content $file -Raw | ConvertFrom-Json).signinMode -ne 'off') { throw 'Upgrade changed opt-out' }
        } elseif ($Folder -eq 'default') {
            if ($LASTEXITCODE -ne 11 -or $fakeTasks.Count -ne 3 -or (Get-Content $file -Raw | ConvertFrom-Json).signinMode -ne 'auto') { throw 'Default sign-in failed' }
            $fakeTasks.Clear()
        } elseif ($LASTEXITCODE -ne 12 -or $fakeTasks.Count -ne 1 -or (Test-Path $file) -or $fakeTasks.WorkBuddyAutoSignin.Actions.Arguments -ne 'external') { throw 'Must report conflict and keep external task' }
    }
    Test-FreshSetup 'skip' -Skip
    Test-FreshSetup 'default'
    $fakeTasks.WorkBuddyAutoSignin = [PSCustomObject]@{TaskName='WorkBuddyAutoSignin'; Actions=@([PSCustomObject]@{Arguments='external'})}
    Test-FreshSetup 'conflict'
    # Pass the exact wizard plan through PowerShell. Do not use a real Windows profile.
    $native = Join-Path $root 'native-case'
    New-Item -ItemType Directory -Path $native | Out-Null
    Copy-Item -LiteralPath "$repo\dist\bin" -Destination $native -Recurse
    $auth = Join-Path $env:LOCALAPPDATA 'CodeBuddyExtension\Data\Public\auth\Tencent-Cloud.coding-copilot.info'
    New-Item -ItemType Directory -Path (Split-Path $auth) -Force | Out-Null
    [IO.File]::WriteAllText($auth,'{"account":{"uid":"sample"},"auth":{"accessToken":"fixture"}}')
    $originalHash = (Get-FileHash $auth).Hash
    & node "$native\bin\migration.cjs" wizard $native 0 0 "$native\plan.txt"
    $approval = [IO.File]::ReadAllText("$native\plan.txt").Substring(0,64)
    & "$root\install.ps1" @flags -InstallDir $native -MigrationApproval $approval -SigninMode off
    $db = Get-Content "$native\profiles.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($db.active -ne 'native' -or $db.profiles[0].boundUid -ne 'sample' -or
        (Test-Path "$native\default") -or (Get-FileHash $auth).Hash -ne $originalHash) { throw 'Adoption failed' }
    Write-Host 'PASS packaged upgrade, damaged config and mocked task ownership'
} finally {
    foreach ($key in $testKeys) { [Environment]::SetEnvironmentVariable($key,$savedEnv[$key],'Process') }
    if ((Test-Path -LiteralPath $sandbox) -and [IO.Path]::GetFullPath($sandbox).StartsWith($temp+'cb-install-test-')) {
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}
