#ifndef MyDistDir
  #define MyDistDir "dist"
#endif
#ifndef MyAppVersion
  #define MyAppVersion "1.2.0"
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
CloseApplications=yes

[Tasks]
Name: "addtopath";  Description: "Add bin\ to User PATH (recommended so 'codebuddy' uses CB Switch)"; GroupDescription: "Setup options:"
Name: "desktopicon"; Description: "Create a Desktop shortcut (CB Switch)"; GroupDescription: "Setup options:"
Name: "autostart";  Description: "Start CB Switch tray automatically with Windows"; GroupDescription: "Setup options:"
Name: "autosignin"; Description: "Install verified auto-signin (88lin/workbuddy-auto-signin, MIT) from GitHub"; GroupDescription: "Optional integration:"; Flags: unchecked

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
function GetInstallArgs(Param: String): String;
var
  Args: String;
begin
  Args := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\install.ps1') + '" -InstallDir "' + ExpandConstant('{app}') + '" -NoLaunch';
  if not WizardIsTaskSelected('addtopath') then
    Args := Args + ' -NoPath';
  if not WizardIsTaskSelected('desktopicon') then
    Args := Args + ' -NoShortcut';
  if not WizardIsTaskSelected('autostart') then
    Args := Args + ' -NoAutostart';
  if WizardIsTaskSelected('autosignin') then
    Args := Args + ' -InstallAutoSignin'
  else
    Args := Args + ' -SigninMode off';
  Result := Args;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
begin
  if CurStep = ssPostInstall then begin
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), GetInstallArgs(''),
                ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
      RaiseException('Configuration failed. Check Node, Python and config.json, then retry setup.');
  end;
end;
