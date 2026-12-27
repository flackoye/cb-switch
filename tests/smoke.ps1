# Runs without touching desktop shortcuts, PATH, tasks or a real profile.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$temp = [IO.Path]::GetTempPath()
$sandbox = Join-Path $temp ('cb-spec-' + [guid]::NewGuid().ToString('N'))
$root = Join-Path $sandbox 'app'
$testKeys = @('USERPROFILE','LOCALAPPDATA','APPDATA','CODEBUDDY_CONFIG_DIR','WORKBUDDY_CONFIG_DIR','CODEBUDDY_API_KEY','CODEBUDDY_AUTH_TOKEN','WORKBUDDY_API_KEY','WORKBUDDY_AUTH_TOKEN')
$savedEnv = @{}
foreach ($key in $testKeys) { $savedEnv[$key] = [Environment]::GetEnvironmentVariable($key) }
try {
    foreach ($key in $testKeys) { [Environment]::SetEnvironmentVariable($key,$null,'Process') }
    $env:USERPROFILE = Join-Path $sandbox 'fixture-user'
    $env:APPDATA = Join-Path $env:USERPROFILE 'AppData\Roaming'
    $env:LOCALAPPDATA = Join-Path $env:USERPROFILE 'AppData\Local'
    & "$repo\install.ps1" -InstallDir $root -NoPath -NoShortcut -NoTasks -NoAutostart -NoLaunch
    foreach ($file in @('profiles.json','workspace','bin\cb_tray.exe','bin\buddy.cjs')) {
        if (!(Test-Path -LiteralPath (Join-Path $root $file))) { throw "Missing $file" }
    }
    $status = & node "$root\bin\buddy.cjs" status-json --cached | ConvertFrom-Json
    if (!$status.ok -or $status.updatedAt -ne 0 -or $status.active -ne 'default') { throw 'Bad initial status' }

    "1`ndark`nQ" | & "$root\bin\cbpick.cmd" settings | Out-Null
    $settings = Get-Content -Raw -LiteralPath "$root\bin\config.json" | ConvertFrom-Json
    if ($settings.theme -ne 'dark') { throw 'Terminal settings launcher failed' }
    # Exercise the real compiled process runner without starting a tray instance.
    $assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes("$root\bin\cb_tray.exe"))
    $popup = $assembly.GetType('CBSwitchTray.TrayPopupWindow', $true)
    $subtext = $popup.GetMethod('BuildSubText', [Reflection.BindingFlags]'Static,NonPublic')
    $row = $assembly.CreateInstance('CBSwitchTray.ProfileRow')
    $row.loggedIn = $true
    $row.balanceStatus = 'pending'
    $pending = $subtext.Invoke($null,@($row,$false,$false,$false))
    $row.balanceStatus = 'auth_rejected'
    $rejected = $subtext.Invoke($null,@($row,$true,$false,$false))
    $row.blockedReason = 'duplicate_uid'
    $row.conflictWith = [string[]]@('personal')
    $blocked = $subtext.Invoke($null,@($row,$true,$false,$false))
    if (!$pending -or !$rejected -or $pending -eq $rejected -or !$blocked.Contains('personal')) {
        throw 'Tray did not distinguish pending, rejected and conflicting identities'
    }
    $type = $assembly.GetType('CBSwitchTray.TrayApp', $true)
    $disabled = $type.GetMethod('DisabledByWindows', [Reflection.BindingFlags]'Static,NonPublic')
    foreach ($state in 2,3,6,7) {
        $argsState = [object[]]::new(1)
        $argsState[0] = [byte[]]@($state,0,0,0,0,0,0,0,0,0,0,0)
        if ($disabled.Invoke($null,$argsState) -ne ($state -in 3,7)) { throw "Wrong startup state: $state" }
    }
    $obj = [Runtime.Serialization.FormatterServices]::GetUninitializedObject($type)
    $flags = [Reflection.BindingFlags]'Instance,NonPublic'
    $type.GetField('_binDir',$flags).SetValue($obj,$root)
    $type.GetField('_nodeExe',$flags).SetValue($obj,(Get-Command node.exe).Source)
    $type.GetField('_buddyScript',$flags).SetValue($obj,"$root\stub.cjs")
    $method = $type.GetMethod('RunBuddy',$flags)
    [IO.File]::WriteAllText("$root\stub.cjs",'setTimeout(()=>console.log("late"),2000)')
    try {
        $method.Invoke($obj,@('watch',250))
        throw 'Timeout not enforced'
    } catch {
        if ($_.Exception.GetBaseException() -isnot [TimeoutException]) { throw }
    }
    [IO.File]::WriteAllText("$root\stub.cjs",'process.stderr.write("x".repeat(1024*1024)); console.log("ok")')
    if ($method.Invoke($obj,@('watch',4000)) -ne 'ok') { throw 'stderr drain failed' }
    Write-Host 'PASS install, initial status, compiled timeout and stderr drain'
} finally {
    foreach ($key in $testKeys) { [Environment]::SetEnvironmentVariable($key,$savedEnv[$key],'Process') }
    if ((Test-Path -LiteralPath $sandbox) -and [IO.Path]::GetFullPath($sandbox).StartsWith($temp+'cb-spec-')) {
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}
