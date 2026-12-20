<#
.SYNOPSIS
  Packages Squirmy for Windows into an Inno Setup installer (.exe) and a portable (.zip) bundle.
  Optionally Authenticode-signs binaries and the installer when signing environment variables are set.

.DESCRIPTION
  Environment variables (optional):
    WINDOWS_SIGN_CERT_BASE64     Base64-encoded PKCS#12 (.pfx) code-signing certificate
    WINDOWS_SIGN_CERT_PASSWORD   Password for the .pfx certificate
    WINDOWS_TIMESTAMP_URL        RFC 3161 timestamp server (default: http://timestamp.digicert.com)
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$Binary,

  [Parameter(Mandatory = $true)]
  [string]$Runtime,

  [Parameter(Mandatory = $false)]
  [string]$Version = "0.0.0",

  [Parameter(Mandatory = $false)]
  [ValidateSet("x64", "arm64")]
  [string]$Arch = "x64",

  [Parameter(Mandatory = $true)]
  [string]$Out,

  [switch]$SkipInstaller,
  [switch]$SkipPortable
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = (Resolve-Path (Join-Path $ScriptDir "..\..")).Path
$BinaryPath = (Resolve-Path $Binary).Path
$RuntimePath = (Resolve-Path $Runtime).Path
$CleanVersion = $Version.TrimStart("v")

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$OutDir = (Resolve-Path $Out).Path

$WorkDir = Join-Path ([System.IO.Path]::GetTempPath()) ("squirmy-win-pkg-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

$PfxPath = $null

function Find-SignTool {
  $cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $kitRoot = Join-Path ${env:ProgramFiles(x86)} "Windows Kits\10\bin"
  if (Test-Path $kitRoot) {
    $found = Get-ChildItem -Path $kitRoot -Filter signtool.exe -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match "\\x64\\" } |
      Sort-Object FullName -Descending |
      Select-Object -First 1
    if ($found) { return $found.FullName }
  }
  return $null
}

function Find-ISCC {
  $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    (Join-Path ${env:ProgramFiles(x86)} "Inno Setup 6\ISCC.exe"),
    (Join-Path $env:ProgramFiles "Inno Setup 6\ISCC.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe")
  )
  foreach ($cand in $candidates) {
    if ($cand -and (Test-Path $cand)) { return $cand }
  }
  return $null
}

function Invoke-CodeSign {
  param(
    [Parameter(Mandatory = $true)][string]$SignTool,
    [Parameter(Mandatory = $true)][string]$CertPath,
    [Parameter(Mandatory = $true)][string]$CertPassword,
    [Parameter(Mandatory = $true)][string]$FilePath
  )
  $timestampUrl = if ($env:WINDOWS_TIMESTAMP_URL) { $env:WINDOWS_TIMESTAMP_URL } else { "http://timestamp.digicert.com" }
  Write-Host "Signing $FilePath..."
  & $SignTool sign `
    /f $CertPath `
    /p $CertPassword `
    /fd SHA256 `
    /tr $timestampUrl `
    /td SHA256 `
    /d "Squirmy Music Server" `
    /du "https://github.com/IsaacThoman/squirmy" `
    $FilePath
  if ($LASTEXITCODE -ne 0) {
    throw "signtool failed for $FilePath with exit code $LASTEXITCODE"
  }
}

try {
  $StageDir = Join-Path $WorkDir "stage"
  $StageRuntime = Join-Path $StageDir "runtime"
  New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

  Write-Host "Staging Windows bundle (v$CleanVersion, windows-$Arch)..."
  $RequiredRuntimeFiles = @(
    "bin\node.exe",
    "postgres\bin\initdb.exe",
    "postgres\bin\postgres.exe",
    "postgres\bin\vcruntime140.dll",
    "postgres\bin\vcruntime140_1.dll",
    "postgres\bin\msvcp140.dll"
  )
  foreach ($relFile in $RequiredRuntimeFiles) {
    $fullPath = Join-Path $RuntimePath $relFile
    if (-not (Test-Path -LiteralPath $fullPath)) {
      throw "Runtime directory is missing required Windows file: $relFile ($fullPath)"
    }
  }

  $StageTray = Join-Path $StageDir "squirmy-tray.exe"
  Copy-Item -LiteralPath $BinaryPath -Destination $StageTray -Force
  Copy-Item -LiteralPath $RuntimePath -Destination $StageRuntime -Recurse -Force

  $CanSign = -not [string]::IsNullOrWhiteSpace($env:WINDOWS_SIGN_CERT_BASE64) -and `
             -not [string]::IsNullOrWhiteSpace($env:WINDOWS_SIGN_CERT_PASSWORD)
  $SignTool = $null

  if ($CanSign) {
    $SignTool = Find-SignTool
    if (-not $SignTool) {
      throw "WINDOWS_SIGN_CERT_BASE64 is set, but signtool.exe was not found on PATH or in Windows Kits."
    }
    $PfxPath = Join-Path $WorkDir "signing-cert.pfx"
    [System.IO.File]::WriteAllBytes($PfxPath, [System.Convert]::FromBase64String($env:WINDOWS_SIGN_CERT_BASE64))

    Invoke-CodeSign -SignTool $SignTool -CertPath $PfxPath -CertPassword $env:WINDOWS_SIGN_CERT_PASSWORD -FilePath $StageTray
    $StageNode = Join-Path $StageRuntime "bin\node.exe"
    if (Test-Path $StageNode) {
      Invoke-CodeSign -SignTool $SignTool -CertPath $PfxPath -CertPassword $env:WINDOWS_SIGN_CERT_PASSWORD -FilePath $StageNode
    }
  } else {
    Write-Host "WINDOWS_SIGN_CERT_BASE64 / WINDOWS_SIGN_CERT_PASSWORD not set; producing unsigned Windows artifacts."
  }

  if (-not $SkipPortable) {
    $ZipName = "Squirmy-$CleanVersion-windows-$Arch-portable.zip"
    $ZipPath = Join-Path $OutDir $ZipName
    if (Test-Path $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
    Write-Host "Creating portable ZIP: $ZipPath"
    Compress-Archive -Path (Join-Path $StageDir "*") -DestinationPath $ZipPath -CompressionLevel Optimal
  }

  if (-not $SkipInstaller) {
    $Iscc = Find-ISCC
    if (-not $Iscc) {
      throw "Inno Setup compiler (ISCC.exe) not found. Install Inno Setup 6 or pass -SkipInstaller."
    }
    $IssPath = Join-Path $ScriptDir "squirmy.iss"
    Write-Host "Compiling Inno Setup installer..."
    & $Iscc `
      "/DAppVersion=$CleanVersion" `
      "/DAppArch=$Arch" `
      "/DTrayBinary=$StageTray" `
      "/DRuntimeDir=$StageRuntime" `
      "/DOutputDir=$OutDir" `
      "/DRepoRoot=$RepoRoot" `
      $IssPath
    if ($LASTEXITCODE -ne 0) {
      throw "ISCC.exe failed with exit code $LASTEXITCODE"
    }

    $SetupExe = Join-Path $OutDir "Squirmy-Setup-$CleanVersion-windows-$Arch.exe"
    if (-not (Test-Path $SetupExe)) {
      throw "Expected installer not found after ISCC build: $SetupExe"
    }
    if ($CanSign) {
      Invoke-CodeSign -SignTool $SignTool -CertPath $PfxPath -CertPassword $env:WINDOWS_SIGN_CERT_PASSWORD -FilePath $SetupExe
    }
    Write-Host "Windows installer ready: $SetupExe"
  }
} finally {
  if ($PfxPath -and (Test-Path $PfxPath)) {
    Remove-Item -LiteralPath $PfxPath -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path $WorkDir) {
    Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
