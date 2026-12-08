import Cocoa
import CoreGraphics

// 生成与 public/icons/brand-logo.svg 一致的 1024x1024 高清 PNG（供 iconutil 生成 AppIcon.icns）
let args = CommandLine.arguments
let outPath = args.count > 1 ? args[1] : "/tmp/lumina-icon-1024.png"

let size = 1024
let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!

NSGraphicsContext.saveGraphicsState()
let ctx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = ctx
let cg = ctx.cgContext

// macOS Big Sur+ 图标留白规范（约 824x824 居中圆角矩形）
let inset: CGFloat = 100
let rect = CGRect(x: inset, y: inset, width: CGFloat(size) - inset * 2, height: CGFloat(size) - inset * 2)
let radius: CGFloat = 196

// 柔和投影
cg.saveGState()
cg.setShadow(offset: CGSize(width: 0, height: -18), blur: 36, color: NSColor(calibratedWhite: 0, alpha: 0.28).cgColor)
let bgPath = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
cg.addPath(bgPath)
cg.setFillColor(NSColor(calibratedRed: 0.97, green: 0.45, blue: 0.09, alpha: 1.0).cgColor)
cg.fillPath()
cg.restoreGState()

// 主背景渐变（琥珀金 -> 炽橙 -> 玫瑰红）
cg.saveGState()
cg.addPath(bgPath)
cg.clip()

let cs = CGColorSpaceCreateDeviceRGB()
let colors = [
    NSColor(calibratedRed: 0.984, green: 0.749, blue: 0.141, alpha: 1.0).cgColor, // #fbbf24
    NSColor(calibratedRed: 0.976, green: 0.451, blue: 0.086, alpha: 1.0).cgColor, // #f97316
    NSColor(calibratedRed: 0.882, green: 0.114, blue: 0.282, alpha: 1.0).cgColor, // #e11d48
] as CFArray
let grad = CGGradient(colorsSpace: cs, colors: colors, locations: [0.0, 0.52, 1.0])!
cg.drawLinearGradient(
    grad,
    start: CGPoint(x: rect.minX, y: rect.maxY),
    end: CGPoint(x: rect.maxX, y: rect.minY),
    options: []
)

// 顶部柔和光泽
let shineColors = [
    NSColor(calibratedWhite: 1.0, alpha: 0.30).cgColor,
    NSColor(calibratedWhite: 1.0, alpha: 0.0).cgColor,
] as CFArray
let shineGrad = CGGradient(colorsSpace: cs, colors: shineColors, locations: [0.0, 1.0])!
cg.drawLinearGradient(
    shineGrad,
    start: CGPoint(x: rect.minX + 120, y: rect.maxY),
    end: CGPoint(x: rect.maxX - 120, y: rect.minY + 140),
    options: []
)

// 光圈环
let center = CGPoint(x: CGFloat(size) / 2, y: CGFloat(size) / 2)
let ringR: CGFloat = 258
cg.setStrokeColor(NSColor(calibratedWhite: 1.0, alpha: 0.28).cgColor)
cg.setLineWidth(26)
cg.strokeEllipse(in: CGRect(x: center.x - ringR, y: center.y - ringR, width: ringR * 2, height: ringR * 2))

// 居中白色播放棱镜（圆角三角形）
let tri = CGMutablePath()
let p1 = CGPoint(x: center.x - 95, y: center.y + 148)
let p2 = CGPoint(x: center.x + 168, y: center.y)
let p3 = CGPoint(x: center.x - 95, y: center.y - 148)
let cornerR: CGFloat = 28
tri.move(to: CGPoint(x: (p1.x + p3.x) / 2, y: (p1.y + p3.y) / 2))
tri.addArc(tangent1End: p1, tangent2End: p2, radius: cornerR)
tri.addArc(tangent1End: p2, tangent2End: p3, radius: cornerR)
tri.addArc(tangent1End: p3, tangent2End: p1, radius: cornerR)
tri.closeSubpath()

cg.saveGState()
cg.setShadow(offset: CGSize(width: 0, height: -8), blur: 18, color: NSColor(calibratedWhite: 0, alpha: 0.22).cgColor)
cg.addPath(tri)
cg.setFillColor(NSColor.white.cgColor)
cg.fillPath()
cg.restoreGState()

// 左上星光点
let dotR: CGFloat = 30
let dotCenter = CGPoint(x: center.x - 165, y: center.y + 150)
cg.setFillColor(NSColor(calibratedRed: 0.996, green: 0.953, blue: 0.780, alpha: 0.95).cgColor)
cg.fillEllipse(in: CGRect(x: dotCenter.x - dotR, y: dotCenter.y - dotR, width: dotR * 2, height: dotR * 2))

cg.restoreGState()
NSGraphicsContext.restoreGraphicsState()

let data = rep.representation(using: .png, properties: [:])!
try data.write(to: URL(fileURLWithPath: outPath))
print("Icon written to \(outPath)")
