param(
  [string]$Version = "1.2.14",
  [string]$SrcDir = "f:\VibeCoding\12聚合影视\dist\LuminaTV-Windows-x64",
  [string]$OutFile = "f:\VibeCoding\12聚合影视\dist\LuminaTV-Setup-Windows-x64.exe",
  [string]$CertVaultDir = "J:\nexatunnel-秘密基地\LuminaTV"
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $scriptDir "..\..")
$pngSrc = Join-Path $repoRoot "public\icons\icon-512.png"
$icoDst = Join-Path $scriptDir "LuminaTV.ico"

function Load-CodeSignCert {
  $pfxPath = if ($env:LUMINA_WIN_PFX) { $env:LUMINA_WIN_PFX } else { Join-Path $CertVaultDir "LuminaTV-CodeSign.pfx" }
  $pwdPath = Join-Path (Split-Path -Parent $pfxPath) "cert-password.txt"
  if (-not (Test-Path $pfxPath)) { return $null }
  $plainPwd = if ($env:LUMINA_WIN_PFX_PASSWORD) {
    $env:LUMINA_WIN_PFX_PASSWORD
  } elseif (Test-Path $pwdPath) {
    (Get-Content -Raw -Encoding UTF8 $pwdPath).Trim()
  } else {
    return $null
  }
  $flags = [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable
  return New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($pfxPath, $plainPwd, $flags)
}

function Sign-Binary([string]$FilePath, $Cert) {
  if (-not $Cert -or -not (Test-Path $FilePath)) { return }
  $res = Set-AuthenticodeSignature -FilePath $FilePath -Certificate $Cert -HashAlgorithm SHA256 -TimestampServer "http://timestamp.digicert.com" -ErrorAction SilentlyContinue
  if (-not $res -or $res.Status -eq 'UnknownError') {
    $res = Set-AuthenticodeSignature -FilePath $FilePath -Certificate $Cert -HashAlgorithm SHA256
  }
  Write-Host ("Signed {0}: Status={1} Thumbprint={2}" -f (Split-Path -Leaf $FilePath), $res.Status, $Cert.Thumbprint)
}

$appStageDir = Join-Path $SrcDir "app"
if (Test-Path $appStageDir) {
  & node (Join-Path $repoRoot "scripts\prepare-package-env.mjs") $appStageDir
  if ($LASTEXITCODE -ne 0) { throw "prepare-package-env failed with exit code $LASTEXITCODE" }
  [System.IO.File]::WriteAllText((Join-Path $appStageDir "lumina-version.txt"), $Version, (New-Object System.Text.UTF8Encoding $false))
}

$signCert = Load-CodeSignCert
if ($signCert) {
  Write-Host "[0/3] Loaded persistent Code Signing cert: $($signCert.Subject) (expires $($signCert.NotAfter.ToString('yyyy-MM-dd')))"
  Sign-Binary (Join-Path $SrcDir "LuminaTV.exe") $signCert
} else {
  Write-Host "[0/3] No Code Signing cert found in vault, building unsigned."
}

# 1. 从 512px 品牌图标生成多分辨率 Windows .ico（256/48/32/16）
Add-Type -AssemblyName System.Drawing
$srcImg = [System.Drawing.Image]::FromFile($pngSrc)
$sizes = @(16, 32, 48, 256)
$pngBlobs = @()
foreach ($sz in $sizes) {
  $bmp = New-Object System.Drawing.Bitmap($sz, $sz)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.DrawImage($srcImg, 0, 0, $sz, $sz)
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  $pngBlobs += ,($ms.ToArray())
  $ms.Dispose()
}
$srcImg.Dispose()

$fs = [System.IO.File]::Open($icoDst, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)
# ICONDIR header: reserved=0, type=1 (ICO), count
$bw.Write([uint16]0)
$bw.Write([uint16]1)
$bw.Write([uint16]$sizes.Count)

$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $sz = $sizes[$i]
  $blob = $pngBlobs[$i]
  $dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
  $bw.Write($dim)              # width
  $bw.Write($dim)              # height
  $bw.Write([byte]0)           # color count
  $bw.Write([byte]0)           # reserved
  $bw.Write([uint16]1)         # planes
  $bw.Write([uint16]32)        # bit count
  $bw.Write([uint32]$blob.Length)
  $bw.Write([uint32]$offset)
  $offset += $blob.Length
}
foreach ($blob in $pngBlobs) {
  $bw.Write($blob)
}
$bw.Close()
$fs.Close()
Write-Host "[1/2] Generated multi-size ICO: $icoDst"

# 2. 调用 NSIS makensis.exe 编译标准 Windows 安装包
$makensis = "C:\Program Files (x86)\NSIS\makensis.exe"
if (-not (Test-Path $makensis)) {
  $cmd = Get-Command makensis -ErrorAction SilentlyContinue
  if ($cmd) { $makensis = $cmd.Source } else { throw "NSIS makensis.exe not found" }
}

$nsi = Join-Path $scriptDir "installer.nsi"
Write-Host "[2/2] Compiling NSIS setup exe (v$Version)..."
& $makensis `
  "/INPUTCHARSET" "UTF8" `
  "/DAPP_VERSION=$Version" `
  "/DSRC_DIR=$SrcDir" `
  "/DOUT_FILE=$OutFile" `
  "/DICON_FILE=$icoDst" `
  $nsi
if ($LASTEXITCODE -ne 0) { throw "makensis failed with exit code $LASTEXITCODE" }

if ($signCert) {
  Write-Host "[3/3] Signing Windows Setup installer..."
  Sign-Binary $OutFile $signCert
}

$info = Get-Item $OutFile
Write-Host ("WIN_SETUP_BUILD_OK: {0} ({1:N1} MB)" -f $info.FullName, ($info.Length / 1MB))
