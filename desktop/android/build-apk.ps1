param(
  [string]$OutApk = "f:\VibeCoding\12聚合影视\dist\LuminaTV-Android.apk"
)

$ErrorActionPreference = "Stop"

$SdkDir = "C:\Users\simpl\AppData\Local\Android\Sdk"
$BuildTools = Join-Path $SdkDir "build-tools\36.1.0"
$AndroidJar = Join-Path $SdkDir "platforms\android-36\android.jar"
$JavaBin = "D:\JavaSDKs\x64\jdk-17.0.12\bin"

$KeystorePath = "J:\nexatunnel-秘密基地\LuminaTV\LuminaTV-Android.jks"
$PwPath = "J:\nexatunnel-秘密基地\LuminaTV\android-keystore-password.txt"

if (-not (Test-Path $KeystorePath) -or -not (Test-Path $PwPath)) {
  throw "Android signing keystore missing in J:\nexatunnel-秘密基地\LuminaTV\"
}
$StorePass = (Get-Content $PwPath -Raw).Trim()

$Root = $PSScriptRoot
$RepoRoot = (Resolve-Path (Join-Path $Root "..\..")).Path
$Work = Join-Path $env:TEMP "lumina-android-build"
if (Test-Path $Work) { Remove-Item $Work -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Work | Out-Null

# [0/5] 导出纯静态 Next.js 前端页面与内置加密源库到打包 assets
Write-Output "[0/5] 构建静态前端页面与打包内置加密源库..."
$WebStage = Join-Path (Split-Path $RepoRoot -Parent) ".lumina-android-web-stage"
if (Test-Path $WebStage) {
  if (Test-Path (Join-Path $WebStage "node_modules")) {
    cmd /c rmdir (Join-Path $WebStage "node_modules") | Out-Null
  }
  Remove-Item $WebStage -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $WebStage | Out-Null

$AssetsStage = Join-Path $Work "assets"
$WebAssetsDest = Join-Path $AssetsStage "web"
New-Item -ItemType Directory -Force -Path $AssetsStage, $WebAssetsDest | Out-Null
Copy-Item (Join-Path $Root "assets\*") $AssetsStage -Recurse -Force
Copy-Item (Join-Path $RepoRoot "sources\lumina-sources.json") (Join-Path $AssetsStage "lumina-sources.json") -Force

try {
  foreach ($f in @("package.json", "next.config.ts", "tsconfig.json", "postcss.config.mjs", "tailwind.config.ts", "next-env.d.ts")) {
    $srcFile = Join-Path $RepoRoot $f
    if (Test-Path $srcFile) { Copy-Item $srcFile (Join-Path $WebStage $f) -Force }
  }
  robocopy (Join-Path $RepoRoot "public") (Join-Path $WebStage "public") /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
  robocopy (Join-Path $RepoRoot "src") (Join-Path $WebStage "src") /E /XD (Join-Path $RepoRoot "src\app\api") /XF "*.test.ts" "*.test.tsx" /NFL /NDL /NJH /NJS /NC /NS | Out-Null
  cmd /c mklink /J (Join-Path $WebStage "node_modules") (Join-Path $RepoRoot "node_modules") | Out-Null

  Push-Location $WebStage
  try {
    $prevDocker = $env:DOCKER_BUILD
    $env:DOCKER_BUILD = $null
    $env:LUMINA_ANDROID_EXPORT = "1"
    $env:NEXT_TELEMETRY_DISABLED = "1"
    & npx next build
    if ($LASTEXITCODE -ne 0) { throw "next export build failed" }
  } finally {
    $env:DOCKER_BUILD = $prevDocker
    $env:LUMINA_ANDROID_EXPORT = $null
    Pop-Location
  }

  robocopy (Join-Path $WebStage "out") $WebAssetsDest /E /NFL /NDL /NJH /NJS /NC /NS | Out-Null
} finally {
  if (Test-Path $WebStage) {
    if (Test-Path (Join-Path $WebStage "node_modules")) {
      cmd /c rmdir (Join-Path $WebStage "node_modules") | Out-Null
    }
    Remove-Item $WebStage -Recurse -Force -ErrorAction SilentlyContinue
  }
}

$ResStage = Join-Path $Work "res"
Copy-Item (Join-Path $Root "res") $ResStage -Recurse -Force

# 从品牌高清 PNG 生成各分辨率桌面图标 + Android TV Leanback 320x180 横幅
Add-Type -AssemblyName System.Drawing
$BrandPng = Join-Path $RepoRoot "public\icons\icon-512.png"
$srcImg = [System.Drawing.Image]::FromFile($BrandPng)

$densities = @{
  "mipmap-mdpi"    = 48
  "mipmap-hdpi"    = 72
  "mipmap-xhdpi"   = 96
  "mipmap-xxhdpi"  = 144
  "mipmap-xxxhdpi" = 192
}
foreach ($kv in $densities.GetEnumerator()) {
  $dir = Join-Path $ResStage $kv.Key
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $sz = $kv.Value
  $bmp = New-Object System.Drawing.Bitmap($sz, $sz)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.DrawImage($srcImg, 0, 0, $sz, $sz)
  $g.Dispose()
  $bmp.Save((Join-Path $dir "ic_launcher.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

# 生成 320x180 Android TV 桌面横幅 (tv_banner.png)
$bannerDir = Join-Path $ResStage "drawable-xhdpi"
New-Item -ItemType Directory -Force -Path $bannerDir | Out-Null
$banner = New-Object System.Drawing.Bitmap(320, 180)
$bg = [System.Drawing.Graphics]::FromImage($banner)
$bg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$bg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$bg.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
  (New-Object System.Drawing.Point(0, 0)),
  (New-Object System.Drawing.Point(320, 180)),
  [System.Drawing.Color]::FromArgb(255, 14, 15, 22),
  [System.Drawing.Color]::FromArgb(255, 34, 24, 16)
)
$bg.FillRectangle($grad, 0, 0, 320, 180)
$grad.Dispose()
$bg.DrawImage($srcImg, 36, 42, 96, 96)
$titleFont = New-Object System.Drawing.Font("Microsoft YaHei", 22, [System.Drawing.FontStyle]::Bold)
$subFont = New-Object System.Drawing.Font("Microsoft YaHei", 11, [System.Drawing.FontStyle]::Regular)
$whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 245, 245, 247))
$amberBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 245, 158, 11))
$bg.DrawString("光影 TV", $titleFont, $whiteBrush, 148, 52)
$bg.DrawString("LuminaTV · 全能聚合影院", $subFont, $amberBrush, 150, 96)
$titleFont.Dispose(); $subFont.Dispose(); $whiteBrush.Dispose(); $amberBrush.Dispose()
$bg.Dispose()
$banner.Save((Join-Path $bannerDir "tv_banner.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$banner.Dispose()
$srcImg.Dispose()

Write-Output "[1/5] 编译 Android 资源..."
$ResZip = Join-Path $Work "compiled-res.zip"
$GenDir = Join-Path $Work "gen"
$ClassesDir = Join-Path $Work "classes"
$DexDir = Join-Path $Work "dex"
New-Item -ItemType Directory -Force -Path $GenDir, $ClassesDir, $DexDir | Out-Null

& "$BuildTools\aapt2.exe" compile --dir $ResStage -o $ResZip
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

$UnalignedApk = Join-Path $Work "unaligned.apk"
& "$BuildTools\aapt2.exe" link -o $UnalignedApk `
  -I $AndroidJar `
  --manifest (Join-Path $Root "AndroidManifest.xml") `
  -A $AssetsStage `
  --java $GenDir `
  --min-sdk-version 23 `
  --target-sdk-version 36 `
  --version-code 134 `
  --version-name "1.2.14" `
  $ResZip
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Output "[2/5] 编译 Java 源码..."
$JavaFiles = @(
  Get-ChildItem $GenDir -Filter "*.java" -Recurse | Select-Object -ExpandProperty FullName
  Get-ChildItem (Join-Path $Root "src") -Filter "*.java" -Recurse | Select-Object -ExpandProperty FullName
)
& "$JavaBin\javac.exe" -encoding UTF-8 --release 11 -classpath $AndroidJar -d $ClassesDir @JavaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Output "[3/5] 打包 DEX..."
$ClassFiles = Get-ChildItem $ClassesDir -Filter "*.class" -Recurse | Select-Object -ExpandProperty FullName
& "$BuildTools\d8.bat" --release --min-api 23 --lib $AndroidJar --output $DexDir @ClassFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Output "[4/5] 合成并 ZipAlign APK..."
Copy-Item (Join-Path $DexDir "classes.dex") (Join-Path $Work "classes.dex") -Force
Push-Location $Work
try {
  # aapt add 将 classes.dex 注入 unaligned.apk
  $aaptExe = Join-Path $BuildTools "aapt.exe"
  & $aaptExe add $UnalignedApk "classes.dex"
  if ($LASTEXITCODE -ne 0) { throw "aapt add classes.dex failed" }

  # Windows 下 aapt2 打包子目录 assets 时可能写入反斜杠路径（如 assets/web\index.html），
  # 统一转为正斜杠 `/` 以确保 Android AssetManager.open("web/...") 在真机上正常读取。
  $NormSrc = @'
import java.io.*;
import java.util.*;
import java.util.zip.*;
public class NormalizeZip {
  public static void main(String[] args) throws Exception {
    File src = new File(args[0]);
    File dst = new File(args[1]);
    try (ZipFile zf = new ZipFile(src);
         ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(dst))) {
      Enumeration<? extends ZipEntry> entries = zf.entries();
      byte[] buf = new byte[16384];
      while (entries.hasMoreElements()) {
        ZipEntry in = entries.nextElement();
        String name = in.getName().replace('\\', '/');
        ZipEntry out = new ZipEntry(name);
        out.setTime(in.getTime());
        if (in.getMethod() == ZipEntry.STORED) {
          out.setMethod(ZipEntry.STORED);
          out.setSize(in.getSize());
          out.setCompressedSize(in.getCompressedSize());
          out.setCrc(in.getCrc());
        }
        zos.putNextEntry(out);
        try (InputStream is = zf.getInputStream(in)) {
          int n;
          while ((n = is.read(buf)) != -1) zos.write(buf, 0, n);
        }
        zos.closeEntry();
      }
    }
  }
}
'@
  $NormPath = Join-Path $Work "NormalizeZip.java"
  [System.IO.File]::WriteAllText($NormPath, $NormSrc, (New-Object System.Text.UTF8Encoding $false))
  & "$JavaBin\javac.exe" -encoding UTF-8 $NormPath
  if ($LASTEXITCODE -ne 0) { throw "NormalizeZip javac failed" }
  $NormApk = Join-Path $Work "normalized.apk"
  & "$JavaBin\java.exe" -cp $Work NormalizeZip $UnalignedApk $NormApk
  if ($LASTEXITCODE -ne 0) { throw "NormalizeZip run failed" }
  Move-Item $NormApk $UnalignedApk -Force
} finally {
  Pop-Location
}

$AlignedApk = Join-Path $Work "aligned.apk"
& "$BuildTools\zipalign.exe" -f -p 4 $UnalignedApk $AlignedApk
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Output "[5/5] V2/V3 正式签名输出: $OutApk"
New-Item -ItemType Directory -Force -Path (Split-Path $OutApk -Parent) | Out-Null
& "$BuildTools\apksigner.bat" sign `
  --ks $KeystorePath `
  --ks-key-alias luminatv `
  --ks-pass "pass:$StorePass" `
  --key-pass "pass:$StorePass" `
  --out $OutApk `
  $AlignedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }

& "$BuildTools\apksigner.bat" verify --verbose $OutApk | Select-Object -First 8
Get-Item $OutApk | Select-Object Name, Length, LastWriteTime
