# Exercise packaged files and mock all Task Scheduler calls.

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$temp = [IO.Path]::GetTempPath()
$root = Join-Path $temp ('cb-install-test-' + [guid]::NewGuid().ToString('N'))
$flags = @{ NoPath=$true; NoShortcut=$true; NoLaunch=$true; NoAutostart=$true; NoTasks=$true }
try {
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
    Write-Host 'PASS packaged upgrade, damaged config and mocked task ownership'
} finally {
    if ((Test-Path -LiteralPath $root) -and [IO.Path]::GetFullPath($root).StartsWith($temp+'cb-install-test-')) {
        Remove-Item -LiteralPath $root -Recurse -Force
    }
}
