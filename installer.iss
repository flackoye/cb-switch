#ifndef MyDistDir
  #define MyDistDir "dist"
#endif
#ifndef MyAppVersion
  #define MyAppVersion "1.3.2"
#endif

[Setup]
AppId={{8D6E432B-2C1B-4D4B-9C2F-CB5A17C8F110}
AppName=CB Switch
AppVersion={#MyAppVersion}
AppPublisher=flackoye
AppPublisherURL=https://github.com/flackoye/cb-switch
AppSupportURL=https://github.com/flackoye/cb-switch/issues
DefaultDirName={localappdata}\CBSwitch
DefaultGroupName=CB Switch
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputBaseFilename=CB-Switch-Setup-v{#MyAppVersion}
SetupIconFile=icons\buddy-ribbon-v1.ico
UninstallDisplayIcon={app}\bin\cb_tray.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
AppMutex=Local\BuddyProfiles.CBSwitch.Tray
CloseApplications=no
ChangesEnvironment=yes

[Tasks]
Name: "addtopath";  Description: "Add bin\ to User PATH (recommended so 'codebuddy' uses CB Switch)"; GroupDescription: "Setup options:"
Name: "desktopicon"; Description: "Create a Desktop shortcut (CB Switch)"; GroupDescription: "Setup options:"
Name: "autostart";  Description: "Start CB Switch tray automatically with Windows"; GroupDescription: "Setup options:"
Name: "autosignin"; Description: "Enable daily auto-sign-in at 00:05 and local alerts (Python 3.10+)"; GroupDescription: "Downloads 88lin/workbuddy-auto-signin from GitHub. Uses local login snapshots for online checks and schedules Windows tasks."; Flags: dontinheritcheck; Check: FreshInstall
Name: "repairsignin"; Description: "Install or repair daily auto-sign-in (Python 3.10+, GitHub download, login snapshots and scheduled tasks)"; GroupDescription: "Existing installation: leave unchecked to keep your sign-in settings."; Flags: unchecked dontinheritcheck; Check: ExistingInstall

Name: "takeover"; Description: "Replace existing CB Switch desktop and startup links with the selected new ones (accounts stay in the old folder)"; GroupDescription: "Switch from another installation:"; Flags: unchecked dontinheritcheck; Check: FreshInstall

[Files]
Source: "{#MyDistDir}\bin\*"; DestDir: "{app}\bin"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "tasks.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "install.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "uninstall.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "config.example.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "README.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\CB Switch"; Filename: "{app}\bin\cbpick.cmd"; WorkingDir: "{app}\bin"; IconFilename: "{app}\bin\icons\buddy-ribbon-v1.ico"
Name: "{group}\CB Switch Tray"; Filename: "{app}\bin\cb_tray.exe"; WorkingDir: "{app}\bin"
Name: "{group}\Uninstall CB Switch"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\bin\cb_tray.exe"; Description: "Launch CB Switch tray now"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\uninstall.ps1"""; RunOnceId: "CBSwitchCleanup"; Flags: runhidden waituntilterminated

[Code]
var
  SigninNotice: String;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpFinished) and (SigninNotice <> '') then
    WizardForm.FinishedLabel.Caption := SigninNotice;
end;

function FreshInstall: Boolean;
begin
  Result := not FileExists(ExpandConstant('{app}\profiles.json')) and
            not FileExists(ExpandConstant('{app}\bin\config.json'));
end;

function ExistingInstall: Boolean;
begin
  Result := not FreshInstall;
end;

function GetInstallArgs(Param: String): String;
var
  Args: String;
begin
  Args := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\install.ps1') + '" -InstallDir "' + ExpandConstant('{app}') + '" -NoLaunch';
  if WizardIsTaskSelected('takeover') then
    Args := Args + ' -ReplaceEntrypoints';
  if not WizardIsTaskSelected('addtopath') then
    Args := Args + ' -NoPath';
  if not WizardIsTaskSelected('desktopicon') then
    Args := Args + ' -NoShortcut';
  if not WizardIsTaskSelected('autostart') then
    Args := Args + ' -NoAutostart';
  Args := Args + ' -ReportSignin';
  if FreshInstall then begin
    if WizardIsTaskSelected('autosignin') then
      Args := Args + ' -InstallAutoSignin'
    else
      Args := Args + ' -SigninMode off';
  end else if WizardIsTaskSelected('repairsignin') then
    Args := Args + ' -InstallAutoSignin';
  Result := Args;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then begin
    // In-place updates replace program files only.
    if ExpandConstant('{param:CBUPDATE|0}') = '1' then Exit;
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), GetInstallArgs(''),
                ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      RaiseException('Could not start configuration.');
    if ResultCode = 10 then begin
      SigninNotice := 'CB Switch is installed. Auto-sign-in setup failed. Previous settings were kept. Check Python 3.10+ with pythonw, GitHub access and existing scheduled tasks, then rerun Setup and choose repair.';
      if WizardSilent then Log('Auto-sign-in setup failed. Previous settings kept.');
    end else if ResultCode = 11 then
      SigninNotice := 'Auto-sign-in enabled. Sign in to CodeBuddy first. Windows checks daily at 00:05 using local login snapshots. Change this in Settings.'
    else if ResultCode <> 0 then
      RaiseException('Configuration failed. Check Node, Python and config.json, then retry setup.');
  end;
end;
