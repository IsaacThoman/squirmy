; Squirmy Windows Installer (Inno Setup 6)
; Invoked via:
;   ISCC.exe /DAppVersion=1.2.3 /DAppArch=x64 /DTrayBinary=... /DRuntimeDir=... /DOutputDir=... /DRepoRoot=... packaging\windows\squirmy.iss

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef AppArch
  #define AppArch "x64"
#endif
#ifndef RepoRoot
  #define RepoRoot "..\.."
#endif
#ifndef OutputDir
  #define OutputDir "dist"
#endif
#ifndef TrayBinary
  #define TrayBinary "dist\squirmy-tray.exe"
#endif
#ifndef RuntimeDir
  #define RuntimeDir "dist\runtime"
#endif

[Setup]
AppId={{8E9A3F6D-4B2C-4E89-B2A1-6D15F38C9A42}
AppName=Squirmy
AppVersion={#AppVersion}
AppVerName=Squirmy {#AppVersion}
AppPublisher=Squirmy
AppPublisherURL=https://github.com/IsaacThoman/squirmy
AppSupportURL=https://github.com/IsaacThoman/squirmy/issues
AppUpdatesURL=https://github.com/IsaacThoman/squirmy/releases
DefaultDirName={localappdata}\Programs\Squirmy
DefaultGroupName=Squirmy
DisableProgramGroupPage=yes
; Per-user installation by default (no elevation prompt required); allows admin override when requested.
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline
OutputDir={#OutputDir}
OutputBaseFilename=Squirmy-Setup-{#AppVersion}-windows-{#AppArch}
SetupIconFile={#RepoRoot}\apps\web\public\favicon.ico
UninstallDisplayIcon={app}\squirmy-tray.exe
UninstallDisplayName=Squirmy Music Server
LicenseFile={#RepoRoot}\LICENSE
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
#if AppArch == "arm64"
ArchitecturesAllowed=arm64
ArchitecturesInstallIn64BitMode=arm64
#else
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
#endif

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "autostart"; Description: "Start Squirmy automatically when I sign in"; GroupDescription: "Startup:"
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "firewall"; Description: "Allow Squirmy through Windows Defender Firewall on private networks"; GroupDescription: "Networking:"; Check: IsAdminInstallMode

[Files]
Source: "{#TrayBinary}"; DestDir: "{app}"; DestName: "squirmy-tray.exe"; Flags: ignoreversion
; Includes bundled Node.js, FFmpeg, fpcalc, PostgreSQL, and app-local MSVC runtime DLLs under runtime\postgres\bin\.
Source: "{#RuntimeDir}\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Squirmy"; Filename: "{app}\squirmy-tray.exe"; WorkingDir: "{app}"; Comment: "Squirmy Music Server"
Name: "{autodesktop}\Squirmy"; Filename: "{app}\squirmy-tray.exe"; WorkingDir: "{app}"; Tasks: desktopicon; Comment: "Squirmy Music Server"

[Registry]
; Optional start-at-login entry under HKCU (user data in %LOCALAPPDATA%\Squirmy is preserved on uninstall).
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "Squirmy"; ValueData: """{app}\squirmy-tray.exe"" --no-open"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
; Replace any existing rule so upgrades do not accumulate duplicate Windows Firewall entries.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Squirmy Music Server"""; Flags: runhidden waituntilterminated; Tasks: firewall; Check: IsAdminInstallMode
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Squirmy Music Server"" dir=in action=allow program=""{app}\runtime\bin\node.exe"" profile=private enable=yes"; Flags: runhidden waituntilterminated; Tasks: firewall; Check: IsAdminInstallMode
Filename: "{app}\squirmy-tray.exe"; Description: "Launch Squirmy"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Squirmy Music Server"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveFirewallRule"; Check: IsAdminInstallMode

[Code]
procedure StopRunningSquirmy();
var
  ResultCode: Integer;
begin
  // Ask the tray daemon (and its supervised Postgres/Node child processes) to exit cleanly before file replacement or removal.
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM squirmy-tray.exe /T', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(1500);
  // Ensure no lingering process holds file handles open during upgrade or uninstall.
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM squirmy-tray.exe /T', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(500);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopRunningSquirmy();
  Result := '';
end;

function InitializeUninstall(): Boolean;
begin
  StopRunningSquirmy();
  // User library config, database, and logs in %LOCALAPPDATA%\Squirmy are intentionally preserved.
  Result := True;
end;
