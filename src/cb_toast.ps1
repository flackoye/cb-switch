param(
    [Parameter(Mandatory=$true)][string]$Message,
    [string]$Title = 'CB Switch 余额提醒'
)
$ErrorActionPreference='Stop'
[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
[void][Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]
[void][Windows.UI.Notifications.ToastNotifier,Windows.UI.Notifications,ContentType=WindowsRuntime]
$app='BuddyProfiles.CBSwitch'
$notifier=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app)
$xml=New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>'+[Security.SecurityElement]::Escape($Title)+'</text><text>'+[Security.SecurityElement]::Escape($Message)+'</text></binding></visual></toast>')
$toast=[Windows.UI.Notifications.ToastNotification]::new($xml)
$toast.ExpirationTime=[DateTimeOffset]::Now.AddHours(2)
$notifier.Show($toast)
