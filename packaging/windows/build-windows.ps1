<#
.SYNOPSIS
  Packages Squirmy Server for Windows into an Inno Setup installer (.exe) and a portable (.zip) bundle.
  Authenticode-signs binaries and the installer using Azure Artifact Signing (preferred) or a legacy PKCS#12 (.pfx) certificate.

.DESCRIPTION
  Environment variables (optional):
    Azure Artifact Signing (preferred):
      WINDOWS_SIGNTOOL_PATH            Path to signtool.exe from Windows SDK Build Tools
      AZURE_CODE_SIGNING_DLIB          Path to Azure.CodeSigning.Dlib.dll
      AZURE_ARTIFACT_SIGNING_METADATA  Path to Artifact Signing metadata JSON file
      WINDOWS_TIMESTAMP_URL            RFC 3161 timestamp server (default: http://timestamp.acs.microsoft.com/)

    Legacy PKCS#12 (.pfx) signing (local/custom builds):
      WINDOWS_SIGN_CERT_BASE64         Base64-encoded PKCS#12 (.pfx) code-signing certificate
      WINDOWS_SIGN_CERT_PASSWORD       Password for the .pfx certificate
      WINDOWS_TIMESTAMP_URL            RFC 3161 timestamp server (default: http://timestamp.digicert.com)

    Verification & policy:
      SQUIRMY_SIGN_WINDOWS             Set to 1 to fail if no signing configuration is present, or 0 to skip signing
      WINDOWS_SIGN_EXPECTED_SUBJECT    Optional substring required in the signer certificate subject (e.g. CN=Isaac Thoman)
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
  [switch]$SkipPortable,
  [switch]$RequireSign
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
  if (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_SIGNTOOL_PATH)) {
    if (-not (Test-Path -LiteralPath $env:WINDOWS_SIGNTOOL_PATH)) {
      throw "WINDOWS_SIGNTOOL_PATH does not exist: $($env:WINDOWS_SIGNTOOL_PATH)"
    }
    return $env:WINDOWS_SIGNTOOL_PATH
  }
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

function Find-7z {
  $cmd = Get-Command 7z.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    (Join-Path $env:ProgramFiles "7-Zip\7z.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "7-Zip\7z.exe")
  )
  foreach ($cand in $candidates) {
    if ($cand -and (Test-Path -LiteralPath $cand)) { return $cand }
  }
  return $null
}

function Verify-CodeSign {
  param(
    [Parameter(Mandatory = $true)][string]$SignTool,
    [Parameter(Mandatory = $true)][string]$FilePath
  )
  Write-Host "Verifying signature on $FilePath..."
  $signature = Get-AuthenticodeSignature -LiteralPath $FilePath
  if ($signature.Status -ne "Valid") {
    throw "Authenticode signature check failed for $FilePath (Status: $($signature.Status), Message: $($signature.StatusMessage))."
  }
  if (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_SIGN_EXPECTED_SUBJECT)) {
    $subject = $signature.SignerCertificate.Subject
    if ($subject -notlike "*$($env:WINDOWS_SIGN_EXPECTED_SUBJECT)*") {
      throw "Unexpected signer certificate subject for ${FilePath}: '$subject' (expected '*$($env:WINDOWS_SIGN_EXPECTED_SUBJECT)*')."
    }
  }
  & $SignTool verify /pa /all /v $FilePath
  if ($LASTEXITCODE -ne 0) {
    throw "signtool verify failed for $FilePath with exit code $LASTEXITCODE"
  }
}

function Invoke-CodeSign {
  param(
    [Parameter(Mandatory = $true)][string]$Mode,
    [Parameter(Mandatory = $true)][string]$SignTool,
    [Parameter(Mandatory = $true)][string]$FilePath,
    [string]$CertPath,
    [string]$CertPassword
  )
  Write-Host "Signing $FilePath ($Mode)..."
  if ($Mode -eq "azure") {
    $timestampUrl = if (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_TIMESTAMP_URL)) {
      $env:WINDOWS_TIMESTAMP_URL
    } else {
      "http://timestamp.acs.microsoft.com/"
    }
    & $SignTool sign `
      /v `
      /fd SHA256 `
      /tr $timestampUrl `
      /td SHA256 `
      /dlib $env:AZURE_CODE_SIGNING_DLIB `
      /dmdf $env:AZURE_ARTIFACT_SIGNING_METADATA `
      /d "Squirmy Server" `
      /du "https://squirmy.fm" `
      $FilePath
  } elseif ($Mode -eq "pfx") {
    $timestampUrl = if (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_TIMESTAMP_URL)) {
      $env:WINDOWS_TIMESTAMP_URL
    } else {
      "http://timestamp.digicert.com"
    }
    & $SignTool sign `
      /f $CertPath `
      /p $CertPassword `
      /fd SHA256 `
      /tr $timestampUrl `
      /td SHA256 `
      /d "Squirmy Server" `
      /du "https://squirmy.fm" `
      $FilePath
  } else {
    throw "Unsupported signing mode: $Mode"
  }

  if ($LASTEXITCODE -ne 0) {
    throw "signtool failed for $FilePath with exit code $LASTEXITCODE"
  }

  Verify-CodeSign -SignTool $SignTool -FilePath $FilePath
}

try {
  $StageDir = Join-Path $WorkDir "stage"
  $StageRuntime = Join-Path $StageDir "runtime"
  New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

  Write-Host "Staging Squirmy Server Windows bundle (v$CleanVersion, windows-$Arch)..."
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

  $HasAzureDlib = -not [string]::IsNullOrWhiteSpace($env:AZURE_CODE_SIGNING_DLIB)
  $HasAzureMetadata = -not [string]::IsNullOrWhiteSpace($env:AZURE_ARTIFACT_SIGNING_METADATA)
  $HasPfxCert = -not [string]::IsNullOrWhiteSpace($env:WINDOWS_SIGN_CERT_BASE64) -and `
                -not [string]::IsNullOrWhiteSpace($env:WINDOWS_SIGN_CERT_PASSWORD)

  $SignMode = $null
  $SignTool = $null

  if ($env:SQUIRMY_SIGN_WINDOWS -eq "0") {
    Write-Host "SQUIRMY_SIGN_WINDOWS=0; producing unsigned Windows artifacts."
  } elseif ($HasAzureDlib -or $HasAzureMetadata) {
    if (-not ($HasAzureDlib -and $HasAzureMetadata)) {
      throw "Incomplete Azure Artifact Signing configuration: both AZURE_CODE_SIGNING_DLIB and AZURE_ARTIFACT_SIGNING_METADATA must be set."
    }
    if (-not (Test-Path -LiteralPath $env:AZURE_CODE_SIGNING_DLIB)) {
      throw "AZURE_CODE_SIGNING_DLIB does not exist: $($env:AZURE_CODE_SIGNING_DLIB)"
    }
    if (-not (Test-Path -LiteralPath $env:AZURE_ARTIFACT_SIGNING_METADATA)) {
      throw "AZURE_ARTIFACT_SIGNING_METADATA does not exist: $($env:AZURE_ARTIFACT_SIGNING_METADATA)"
    }
    $SignMode = "azure"
  } elseif ($HasPfxCert) {
    $SignMode = "pfx"
  }

  if (($RequireSign -or $env:SQUIRMY_SIGN_WINDOWS -eq "1") -and -not $SignMode) {
    throw "Windows code signing is required, but neither Azure Artifact Signing nor PKCS#12 (.pfx) credentials are configured."
  }

  if ($SignMode) {
    $SignTool = Find-SignTool
    if (-not $SignTool) {
      throw "Windows signing is configured ($SignMode), but signtool.exe was not found via WINDOWS_SIGNTOOL_PATH, PATH, or Windows Kits."
    }
    if ($SignMode -eq "pfx") {
      $PfxPath = Join-Path $WorkDir "signing-cert.pfx"
      [System.IO.File]::WriteAllBytes($PfxPath, [System.Convert]::FromBase64String($env:WINDOWS_SIGN_CERT_BASE64))
    }

    Invoke-CodeSign -Mode $SignMode -SignTool $SignTool -FilePath $StageTray -CertPath $PfxPath -CertPassword $env:WINDOWS_SIGN_CERT_PASSWORD
    $StageNode = Join-Path $StageRuntime "bin\node.exe"
    if (Test-Path -LiteralPath $StageNode) {
      Invoke-CodeSign -Mode $SignMode -SignTool $SignTool -FilePath $StageNode -CertPath $PfxPath -CertPassword $env:WINDOWS_SIGN_CERT_PASSWORD
    }
  } else {
    Write-Host "No Windows signing credentials configured; producing unsigned Windows artifacts."
  }

  if (-not $SkipPortable) {
    $ZipName = "Squirmy-Server-$CleanVersion-windows-$Arch-portable.zip"
    $ZipPath = Join-Path $OutDir $ZipName
    if (Test-Path $ZipPath) { Remove-Item -LiteralPath $ZipPath -Force }
    Write-Host "Creating portable ZIP: $ZipPath"
    $SevenZip = Find-7z
    if ($SevenZip) {
      Push-Location $StageDir
      try {
        & $SevenZip a -tzip -mmt=on -mx=5 $ZipPath * | Out-Null
        if ($LASTEXITCODE -ne 0) {
          throw "7z.exe failed with exit code $LASTEXITCODE"
        }
      } finally {
        Pop-Location
      }
    } else {
      Compress-Archive -Path (Join-Path $StageDir "*") -DestinationPath $ZipPath -CompressionLevel Optimal
    }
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

    $SetupExe = Join-Path $OutDir "Squirmy-Server-Setup-$CleanVersion-windows-$Arch.exe"
    if (-not (Test-Path -LiteralPath $SetupExe)) {
      throw "Expected installer not found after ISCC build: $SetupExe"
    }
    if ($SignMode) {
      Invoke-CodeSign -Mode $SignMode -SignTool $SignTool -FilePath $SetupExe -CertPath $PfxPath -CertPassword $env:WINDOWS_SIGN_CERT_PASSWORD
    }
    Write-Host "Windows installer ready: $SetupExe"
  }
} finally {
  if ($PfxPath -and (Test-Path -LiteralPath $PfxPath)) {
    Remove-Item -LiteralPath $PfxPath -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $WorkDir) {
    Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
