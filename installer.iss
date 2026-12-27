#ifndef MyDistDir
  #define MyDistDir "dist"
#endif
#ifndef MyAppVersion
  #define MyAppVersion "1.4.1"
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

[Languages]
Name: "zhcn"; MessagesFile: "vendor\ChineseSimplified.isl"

[Tasks]
Name: "addtopath"; Description: "让终端和 Orca 通过 CB Switch 启动 CodeBuddy（推荐）"; GroupDescription: "常用设置"
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "常用设置"
Name: "autostart"; Description: "开机自动启动托盘"; GroupDescription: "常用设置"
Name: "autosignin"; Description: "每天 00:05 自动签到并开启本地提醒"; GroupDescription: "可选功能 · 使用登录快照联网签到，需要 Python 3.10+。不勾选仍可手动刷新积分。"; Flags: dontinheritcheck; Check: FreshInstall
Name: "repairsignin"; Description: "安装或修复自动签到和本地提醒（需要 Python 3.10+）"; GroupDescription: "保留原签到设置请留空"; Flags: unchecked dontinheritcheck; Check: ExistingInstall
Name: "takeover"; Description: "将已选的桌面快捷方式和开机自启指向新版（不迁移旧账号）"; GroupDescription: "从其他目录换装"; Flags: unchecked dontinheritcheck; Check: FreshInstall

[Files]
Source: "{#MyDistDir}\bin\migration.cjs"; Flags: dontcopy
Source: "{#MyDistDir}\bin\*"; DestDir: "{app}\bin"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "tasks.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "install.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "uninstall.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "config.example.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "README.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\CB Switch"; Filename: "{app}\bin\cbpick.cmd"; WorkingDir: "{app}\bin"; IconFilename: "{app}\bin\icons\buddy-ribbon-v1.ico"
Name: "{group}\CB Switch 托盘"; Filename: "{app}\bin\cb_tray.exe"; WorkingDir: "{app}\bin"
Name: "{group}\卸载 CB Switch"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\bin\cb_tray.exe"; Description: "立即启动 CB Switch 托盘"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\uninstall.ps1"""; RunOnceId: "CBSwitchCleanup"; Flags: runhidden waituntilterminated

[Code]
var
  SigninNotice, MigrationApproval: String;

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

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Args, ReportPath, Details: String;
  Raw: AnsiString;
begin
  Result := '';
  MigrationApproval := '';
  if not FreshInstall or (ExpandConstant('{param:CBUPDATE|0}') = '1') then Exit;
  if not FileExists(ExpandConstant('{tmp}\migration.cjs')) then ExtractTemporaryFile('migration.cjs');
  ReportPath := ExpandConstant('{tmp}\migration.txt');
  DeleteFile(ReportPath);
  Args := '"' + ExpandConstant('{tmp}\migration.cjs') + '" wizard "' + ExpandConstant('{app}') + '"';
  if WizardIsTaskSelected('autosignin') then Args := Args + ' 1' else Args := Args + ' 0';
  if WizardIsTaskSelected('addtopath') then Args := Args + ' 1' else Args := Args + ' 0';
  if not Exec('node.exe', Args + ' "' + ReportPath + '"', ExpandConstant('{tmp}'),
              SW_HIDE, ewWaitUntilTerminated, Code) or not LoadStringFromFile(ReportPath, Raw) then begin
    Result := '无法检查原有环境，请确认已安装 Node.js 18 或更高版本。';
    Exit;
  end;
  Details := UTF8Decode(Raw);
  if (Code <> 0) or (Length(Details) < 64) then begin
    Result := '安装已暂停。' + Details;
    Exit;
  end;
  MigrationApproval := Copy(Details, 1, 64);
  Delete(Details, 1, 64);
  if Details <> '' then begin
    if WizardSilent then begin
      Result := '迁移有以下影响，请使用交互式安装确认。' + #13#10 + Details;
      Log(Result);
      Exit;
    end;
    if SuppressibleMsgBox('检测到原有 CodeBuddy 环境。继续前请确认以下影响。' + #13#10#13#10 +
      Details + #13#10#13#10 + '继续并沿用原环境吗？', mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) <> IDYES then
      Result := '已暂停，未迁移。可返回调整安装选项或取消安装。';
  end;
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
  if MigrationApproval <> '' then Args := Args + ' -MigrationApproval ' + MigrationApproval;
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
      RaiseException('无法启动配置程序。');
    case ResultCode of
      0: Exit;
      10: SigninNotice := '未能配置自动签到，已保留原设置。请检查安装目录的组件及计划任务权限后重新运行安装程序，勾选“安装或修复自动签到”。';
      11: SigninNotice := '自动签到已开启。登录后每天 00:05 尝试签到。点击“完成”即可开始使用。';
      12: SigninNotice := '检测到旧版或独立工具的同名计划任务，已保留原有任务和设置，新版未接管签到。仍可手动刷新积分。如需改用新版，请先通过原工具移除旧任务，再运行本安装程序并勾选“安装或修复自动签到”。';
      13: SigninNotice := '自动签到配置未完成。请安装 Python 3.10 或更高版本（含 pythonw），再运行安装程序并勾选“安装或修复自动签到”。';
    else
      RaiseException('配置失败，请检查 Node.js 和安装目录中的配置文件后重试。');
    end;
    if ResultCode <> 11 then
      SuppressibleMsgBox(SigninNotice, mbInformation, MB_OK, IDOK);
  end;
end;
