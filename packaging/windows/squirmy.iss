; Squirmy Server Windows Installer (Inno Setup 6)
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
AppName=Squirmy Server
AppVersion={#AppVersion}
AppVerName=Squirmy Server {#AppVersion}
AppPublisher=Isaac Thoman
AppPublisherURL=https://github.com/IsaacThoman/squirmy
AppSupportURL=https://github.com/IsaacThoman/squirmy/issues
AppUpdatesURL=https://github.com/IsaacThoman/squirmy/releases
DefaultDirName={localappdata}\Programs\Squirmy Server
DefaultGroupName=Squirmy Server
DisableProgramGroupPage=yes
; Per-user installation by default (no elevation prompt required); allows admin override when requested.
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=commandline
OutputDir={#OutputDir}
OutputBaseFilename=Squirmy-Server-Setup-{#AppVersion}-windows-{#AppArch}
SetupIconFile={#RepoRoot}\apps\web\public\favicon.ico
UninstallDisplayIcon={app}\squirmy-tray.exe
UninstallDisplayName=Squirmy Server
LicenseFile={#RepoRoot}\LICENSE
Compression=lzma2/normal
SolidCompression=yes
LZMAUseSeparateProcess=yes
LZMANumBlockThreads=4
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
Name: "autostart"; Description: "Start Squirmy Server automatically when I sign in"; GroupDescription: "Startup:"
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked
Name: "firewall"; Description: "Allow Squirmy Server through Windows Defender Firewall on private networks"; GroupDescription: "Networking:"; Check: IsAdminInstallMode

[Files]
Source: "{#TrayBinary}"; DestDir: "{app}"; DestName: "squirmy-tray.exe"; Flags: ignoreversion
; Includes bundled Node.js, FFmpeg, fpcalc, PostgreSQL, and app-local MSVC runtime DLLs under runtime\postgres\bin\.
Source: "{#RuntimeDir}\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Squirmy Server"; Filename: "{app}\squirmy-tray.exe"; WorkingDir: "{app}"; Comment: "Squirmy Music Server"
Name: "{autodesktop}\Squirmy Server"; Filename: "{app}\squirmy-tray.exe"; WorkingDir: "{app}"; Tasks: desktopicon; Comment: "Squirmy Music Server"

[Registry]
; Optional start-at-login entry under HKCU (user data in %LOCALAPPDATA%\Squirmy is preserved on uninstall).
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "SquirmyServer"; ValueData: """{app}\squirmy-tray.exe"" --no-open"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
; Replace any existing rule (including legacy name) so upgrades do not accumulate duplicate Windows Firewall entries.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Squirmy Music Server"""; Flags: runhidden waituntilterminated; Tasks: firewall; Check: IsAdminInstallMode
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Squirmy Server"""; Flags: runhidden waituntilterminated; Tasks: firewall; Check: IsAdminInstallMode
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Squirmy Server"" dir=in action=allow program=""{app}\runtime\bin\node.exe"" profile=private enable=yes"; Flags: runhidden waituntilterminated; Tasks: firewall; Check: IsAdminInstallMode
Filename: "{app}\squirmy-tray.exe"; Description: "Launch Squirmy Server"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Squirmy Server"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveFirewallRule"; Check: IsAdminInstallMode
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Squirmy Music Server"""; Flags: runhidden waituntilterminated; RunOnceId: "RemoveLegacyFirewallRule"; Check: IsAdminInstallMode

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

procedure RemoveLegacyShortcutIfTray(const ShortcutPath: String);
var
  Shell, Shortcut: Variant;
  Target: String;
begin
  if not FileExists(ShortcutPath) then
    Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Shortcut := Shell.CreateShortcut(ShortcutPath);
    Target := Lowercase(String(Shortcut.TargetPath));
    if Pos('squirmy-tray.exe', Target) > 0 then
      DeleteFile(ShortcutPath);
  except
    // Never fail installation or modify shortcuts whose target cannot be verified.
  end;
end;

procedure CleanupLegacyServerEntries();
var
  RunValue: String;
begin
  // Remove the legacy Squirmy server autostart value only if it targets squirmy-tray.exe,
  // leaving any Squirmy desktop client (Squirmy.exe) entry untouched.
  if RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'Squirmy', RunValue) then
  begin
    if Pos('squirmy-tray.exe', Lowercase(RunValue)) > 0 then
      RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'Squirmy');
  end;
  RemoveLegacyShortcutIfTray(ExpandConstant('{autoprograms}\Squirmy.lnk'));
  RemoveLegacyShortcutIfTray(ExpandConstant('{autodesktop}\Squirmy.lnk'));
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    CleanupLegacyServerEntries();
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
