# Generates all official 光影 · LuminaTV icons (PNG, Apple Touch Icon, favicon.ico, Windows LuminaTV.ico)
# Matches src/app/icon.svg and desktop/macos/make-icon.swift pixel-for-pixel.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$repoRoot = Resolve-Path (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "..")
$iconsDir = Join-Path $repoRoot "public\icons"
$winDir = Join-Path $repoRoot "desktop\windows"
New-Item -ItemType Directory -Force -Path $iconsDir, $winDir | Out-Null

function New-RoundedRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Render-LuminaIcon([int]$Size, [bool]$FullBleed) {
  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = [float]$Size / 64.0
  $pad = if ($FullBleed) { 0.0 } else { 4.0 * $s }
  $boxW = [float]$Size - 2.0 * $pad
  $radius = if ($FullBleed) { 0.0 } else { 16.0 * $s }

  # 1. Warm amber -> orange -> rose gradient background (full span 0..Size avoids GDI+ tile wrap)
  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF($Size, $Size)),
    [System.Drawing.Color]::FromArgb(255, 251, 191, 36),
    [System.Drawing.Color]::FromArgb(255, 225, 29, 72)
  )
  $blend = New-Object System.Drawing.Drawing2D.ColorBlend
  $blend.Colors = @(
    [System.Drawing.Color]::FromArgb(255, 251, 191, 36), # #fbbf24
    [System.Drawing.Color]::FromArgb(255, 249, 115, 22), # #f97316
    [System.Drawing.Color]::FromArgb(255, 225, 29, 72)   # #e11d48
  )
  $blend.Positions = @(0.0, 0.52, 1.0)
  $bgBrush.InterpolationColors = $blend

  # 2. Subtle top-left glass shine overlay
  $shineBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF($Size, $Size)),
    [System.Drawing.Color]::FromArgb(72, 255, 255, 255),
    [System.Drawing.Color]::FromArgb(0, 255, 255, 255)
  )

  if ($FullBleed) {
    $g.FillRectangle($bgBrush, 0, 0, $Size, $Size)
    $g.FillRectangle($shineBrush, 0, 0, $Size, $Size)
  } else {
    $bgPath = New-RoundedRectPath $pad $pad $boxW $boxW $radius
    $g.FillPath($bgBrush, $bgPath)
    $g.FillPath($shineBrush, $bgPath)
    $bgPath.Dispose()
  }
  $bgBrush.Dispose()
  $shineBrush.Dispose()

  # 3. Cinema aperture ring (cx=32, cy=32, r=19, stroke-opacity=0.28, stroke-width=2)
  $ringPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(72, 255, 255, 255), (2.0 * $s))
  $g.DrawEllipse($ringPen, (13.0 * $s), (13.0 * $s), (38.0 * $s), (38.0 * $s))
  $ringPen.Dispose()

  # 4. Crisp white play prism (rounded corners via thick round-join pen + fill)
  $triPts = [System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF((27.5 * $s), (21.5 * $s))),
    (New-Object System.Drawing.PointF((45.0 * $s), (31.3 * $s))),
    (New-Object System.Drawing.PointF((27.5 * $s), (41.1 * $s)))
  )
  $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $roundPen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, (2.6 * $s))
  $roundPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.FillPolygon($whiteBrush, $triPts)
  $g.DrawPolygon($roundPen, $triPts)
  $whiteBrush.Dispose()
  $roundPen.Dispose()

  # 5. Subtle sparkle dot (cx=20.5, cy=21.5, r=2.2, #fef3c7)
  $dotBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 254, 243, 199))
  $g.FillEllipse($dotBrush, (18.3 * $s), (19.3 * $s), (4.4 * $s), (4.4 * $s))
  $dotBrush.Dispose()

  $g.Dispose()
  return $bmp
}

function Write-MultiSizeIco([string]$OutPath, [int[]]$Sizes) {
  $blobs = @()
  foreach ($sz in $Sizes) {
    $bmp = Render-LuminaIcon $sz $false
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $blobs += ,($ms.ToArray())
    $ms.Dispose()
  }
  $fs = [System.IO.File]::Open($OutPath, [System.IO.FileMode]::Create)
  $bw = New-Object System.IO.BinaryWriter($fs)
  $bw.Write([uint16]0)
  $bw.Write([uint16]1)
  $bw.Write([uint16]$Sizes.Count)
  $offset = 6 + 16 * $Sizes.Count
  for ($i = 0; $i -lt $Sizes.Count; $i++) {
    $sz = $Sizes[$i]
    $blob = $blobs[$i]
    $dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
    $bw.Write($dim)
    $bw.Write($dim)
    $bw.Write([byte]0)
    $bw.Write([byte]0)
    $bw.Write([uint16]1)
    $bw.Write([uint16]32)
    $bw.Write([uint32]$blob.Length)
    $bw.Write([uint32]$offset)
    $offset += $blob.Length
  }
  foreach ($blob in $blobs) { $bw.Write($blob) }
  $bw.Close()
  $fs.Close()
}

# Generate PWA PNG icons
foreach ($sz in @(48, 96, 144, 192, 512)) {
  $bmp = Render-LuminaIcon $sz $false
  $bmp.Save((Join-Path $iconsDir "icon-$sz.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

# Generate iOS Apple Touch Icon (180x180 full-bleed opaque square so iOS squircle mask has no black corners)
$appleBmp = Render-LuminaIcon 180 $true
$appleBmp.Save((Join-Path $iconsDir "apple-touch-icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$appleBmp.Save((Join-Path $repoRoot "public\apple-touch-icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$appleBmp.Dispose()

# Generate web root favicon.ico + Windows LuminaTV.ico
Write-MultiSizeIco (Join-Path $repoRoot "public\favicon.ico") @(16, 32, 48)
Write-MultiSizeIco (Join-Path $winDir "LuminaTV.ico") @(16, 32, 48, 256)

Write-Host "ALL_BRAND_ICONS_GENERATED_OK"
