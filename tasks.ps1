# Every action goes through our mode-aware launcher. Never replace an external task.
function Set-CBSwitchTasks {
    param([string]$BinDir, [string]$Pythonw, [bool]$Enable)
    $launcher = Join-Path $BinDir 'cb_watch.pyw'
    $jobs = @(
        @{ Name='WorkBuddyAutoSignin'; Action='silent'; Times=@('00:05') },
        @{ Name='WorkBuddyGrowthPoll'; Action='silent-poll'; Times=@('01:00','05:00','09:00','13:00','17:00','21:00') },
        @{ Name='CBSwitchAlertWatch'; Action='watch'; Times=@('00:15','01:10','05:10','09:10','13:10','17:10','21:10') }
    )
    if ($Enable) {
        if (!$Pythonw) { throw 'Python 3.10+ with pythonw is required for tasks.' }
        $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    }
    $existing = @(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop)
    # Check all names before registering anything. Leave independently managed tasks alone.
    $plan = foreach ($job in $jobs) {
        $name = $job.Name
        $argument = '"' + $launcher + '" ' + $job.Action
        $task = $existing | Where-Object { $_.TaskName -eq $name }
        $owned = $task -and $task.Actions.Count -eq 1 -and ($task.Actions.Arguments -eq $argument -or
            ($name -eq 'CBSwitchAlertWatch' -and $task.Actions.Arguments -eq ('"' + $launcher + '"')))
        if ($task -and !$owned) {
            if ($Enable) { throw "Independent task already exists: $name" }
            Write-Warning "Preserving independent task $name."
            continue
        }
        [PSCustomObject]@{Name=$name; Argument=$argument; Owned=[bool]$owned; Times=$job.Times}
    }
    foreach ($entry in $plan) {
        $name = $entry.Name
        $argument = $entry.Argument
        $owned = $entry.Owned
        if ($Enable) {
            $action = New-ScheduledTaskAction -Execute $Pythonw -Argument $argument
            $triggers = foreach ($time in $entry.Times) { New-ScheduledTaskTrigger -Daily -At $time }
            Register-ScheduledTask -TaskName $name -TaskPath '\' -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Force:$owned -ErrorAction Stop | Out-Null
        } elseif ($owned) {
            Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false -ErrorAction Stop
        }
    }
}
