#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK_DIR="/tmp/lumina-mac-native"
SRC_APP_DIR="${1:-/Users/nexa/Downloads/LuminaTV-macOS-arm64 (2)}"
OUT_DMG="${2:-/Users/nexa/Desktop/LuminaTV-macOS-arm64.dmg}"
VERSION="${3:-1.2.14}"

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR/stage"

echo "[1/5] 生成高清 AppIcon.icns..."
swift "$SCRIPT_DIR/make-icon.swift" "$WORK_DIR/icon-1024.png"
ICONSET="$WORK_DIR/AppIcon.iconset"
mkdir -p "$ICONSET"
for sz in 16 32 128 256 512; do
  sips -z $sz $sz "$WORK_DIR/icon-1024.png" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
  sz2=$((sz * 2))
  sips -z $sz2 $sz2 "$WORK_DIR/icon-1024.png" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$WORK_DIR/AppIcon.icns"

echo "[2/5] 编译原生 Swift 客户端 (arm64)..."
APP_BUNDLE="$WORK_DIR/stage/LuminaTV.app"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources/runtime"
swiftc -O -target arm64-apple-macosx12.0 \
  -framework Cocoa -framework WebKit -framework CFNetwork \
  "$SCRIPT_DIR/LuminaTV.swift" \
  -o "$APP_BUNDLE/Contents/MacOS/LuminaTV"

echo "[3/5] 组装自包含 LuminaTV.app Bundle..."
cp "$WORK_DIR/AppIcon.icns" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"
cp "$SRC_APP_DIR/runtime/node-mac-arm64" "$APP_BUNDLE/Contents/Resources/runtime/node"
chmod +x "$APP_BUNDLE/Contents/Resources/runtime/node" "$APP_BUNDLE/Contents/MacOS/LuminaTV"
cp -R "$SRC_APP_DIR/app" "$APP_BUNDLE/Contents/Resources/app"
PREPARE_ENV_SCRIPT=""
for cand in "$SCRIPT_DIR/../../scripts/prepare-package-env.mjs" "$SCRIPT_DIR/prepare-package-env.mjs"; do
  if [ -f "$cand" ]; then
    PREPARE_ENV_SCRIPT="$cand"
    break
  fi
done
if [ -n "$PREPARE_ENV_SCRIPT" ]; then
  "$APP_BUNDLE/Contents/Resources/runtime/node" "$PREPARE_ENV_SCRIPT" "$APP_BUNDLE/Contents/Resources/app"
fi
printf "%s" "${VERSION}" > "$APP_BUNDLE/Contents/Resources/app/lumina-version.txt"

cat > "$APP_BUNDLE/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>LuminaTV</string>
  <key>CFBundleIdentifier</key>
  <string>com.luminatv.app</string>
  <key>CFBundleName</key>
  <string>LuminaTV</string>
  <key>CFBundleDisplayName</key>
  <string>光影 · LuminaTV</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsArbitraryLoads</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

echo "[4/5] 签名与校验 LuminaTV.app..."
xattr -cr "$APP_BUNDLE"
SIGN_ID="${LUMINA_MAC_SIGN_IDENTITY:--}"
codesign --force --deep --sign "$SIGN_ID" --identifier com.luminatv.app "$APP_BUNDLE"
codesign --verify --deep --strict "$APP_BUNDLE"

echo "[5/5] 生成标准 DMG 安装镜像: $OUT_DMG"
ln -s /Applications "$WORK_DIR/stage/Applications"
cat > "$WORK_DIR/stage/首次安装说明.txt" <<'README_EOF'
======================================================
        光影 · LuminaTV（macOS 原生桌面版）
======================================================

【一、安装步骤】
  1. 将本窗口中的「LuminaTV.app」拖拽到右侧「Applications（应用程序）」文件夹。
  2. 从「应用程序」或启动台打开「光影 · LuminaTV」。

【二、首次打开如遇 macOS 安全拦截（仅首次需要）】
  因本软件为开源免费项目、采用本地自签名（未购买苹果年费公证），
  从网络下载后首次启动可能触发 macOS 安全提示，按以下任一方式放行即可：

  ▶ 情况 A：提示「无法打开“LuminaTV”，因为 Apple 无法检查其是否包含恶意软件」
    1. 点击弹窗上的「完成」或「好」。
    2. 打开「系统设置」→「隐私与安全性」，拉到页面最底部。
    3. 找到关于 LuminaTV 的提示，点击「仍要打开」并输入开机密码即可。

  ▶ 情况 B：提示「“LuminaTV”已损坏，无法打开」（文件未损坏，是隔离标记导致）
    打开 macOS 自带的「终端（Terminal）」，复制粘贴下面这一行命令并回车：

      xattr -cr /Applications/LuminaTV.app && open /Applications/LuminaTV.app

    解除下载隔离属性后应用会自动启动，以后直接双击图标即可正常使用。

【三、常用说明】
  • 观影零门槛：打开即看，无需登录；点击右上角 ⚙️「设置」会显示本机随机生成的初始密码（可在设置中修改）。
  • 菜单栏托盘：运行后屏幕右上角菜单栏会出现光影图标，支持局域网共享、开机自启、关闭行为设置。
  • 项目主页：https://github.com/bytesmiracle/LuminaTV
README_EOF
rm -f "$OUT_DMG"
hdiutil create -volname "光影 · LuminaTV" -srcfolder "$WORK_DIR/stage" -ov -format UDZO "$OUT_DMG" >/dev/null
ls -lh "$OUT_DMG"
echo "DMG_BUILD_OK"
