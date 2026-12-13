//go:build windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/jchv/go-webview2/pkg/edge"
)

// Windows 原生桌面应用窗口（WebView2 + 自定义暗色标题栏 + 局域网共享地址横向滚动跑马灯 + 一体化系统托盘）。
// 与 macOS 原生客户端对齐：双击 LuminaTV.exe 直接呈现独立桌面 App 窗口，不再弹出系统浏览器标签页。

var (
	gdi32  = syscall.NewLazyDLL("gdi32.dll")
	dwmapi = syscall.NewLazyDLL("dwmapi.dll")

	procCreateCompatibleDC     = gdi32.NewProc("CreateCompatibleDC")
	procDeleteDC               = gdi32.NewProc("DeleteDC")
	procCreateCompatibleBitmap = gdi32.NewProc("CreateCompatibleBitmap")
	procDeleteObject           = gdi32.NewProc("DeleteObject")
	procSelectObject           = gdi32.NewProc("SelectObject")
	procBitBlt                 = gdi32.NewProc("BitBlt")
	procCreateSolidBrush       = gdi32.NewProc("CreateSolidBrush")
	procCreatePen              = gdi32.NewProc("CreatePen")
	procRoundRect              = gdi32.NewProc("RoundRect")
	procFillRect               = user32.NewProc("FillRect")
	procCreateFontW            = gdi32.NewProc("CreateFontW")
	procSetBkMode              = gdi32.NewProc("SetBkMode")
	procSetTextColor           = gdi32.NewProc("SetTextColor")
	procDrawTextW              = user32.NewProc("DrawTextW")
	procGetTextExtentPoint32W  = gdi32.NewProc("GetTextExtentPoint32W")
	procIntersectClipRect      = gdi32.NewProc("IntersectClipRect")
	procSaveDC                 = gdi32.NewProc("SaveDC")
	procRestoreDC              = gdi32.NewProc("RestoreDC")

	procSetWindowPos              = user32.NewProc("SetWindowPos")
	procShowWindow                = user32.NewProc("ShowWindow")
	procBeginPaint                = user32.NewProc("BeginPaint")
	procEndPaint                  = user32.NewProc("EndPaint")
	procInvalidateRect            = user32.NewProc("InvalidateRect")
	procGetClientRect             = user32.NewProc("GetClientRect")
	procScreenToClient            = user32.NewProc("ScreenToClient")
	procSetTimer                  = user32.NewProc("SetTimer")
	procKillTimer                 = user32.NewProc("KillTimer")
	procIsZoomed                  = user32.NewProc("IsZoomed")
	procIsIconic                  = user32.NewProc("IsIconic")
	procTrackMouseEvent           = user32.NewProc("TrackMouseEvent")
	procLoadCursorW               = user32.NewProc("LoadCursorW")
	procSetCursor                 = user32.NewProc("SetCursor")
	procDrawIconEx                = user32.NewProc("DrawIconEx")
	procExtractIconExW            = shell32.NewProc("ExtractIconExW")
	procFindWindowW               = user32.NewProc("FindWindowW")
	procMonitorFromWindow         = user32.NewProc("MonitorFromWindow")
	procGetMonitorInfoW           = user32.NewProc("GetMonitorInfoW")
	procGetWindowLongW            = user32.NewProc("GetWindowLongW")
	procSetWindowLongW            = user32.NewProc("SetWindowLongW")
	procGetDpiForWindow           = user32.NewProc("GetDpiForWindow")
	procGetSystemMetricsForDpi    = user32.NewProc("GetSystemMetricsForDpi")
	procSetProcessDpiAwareCtx     = user32.NewProc("SetProcessDpiAwarenessContext")
	procSetProcessDPIAware        = user32.NewProc("SetProcessDPIAware")
	procOpenClipboard             = user32.NewProc("OpenClipboard")
	procEmptyClipboard            = user32.NewProc("EmptyClipboard")
	procSetClipboardData          = user32.NewProc("SetClipboardData")
	procCloseClipboard            = user32.NewProc("CloseClipboard")
	procSendMessageW              = user32.NewProc("SendMessageW")
	procGlobalAlloc               = kernel32.NewProc("GlobalAlloc")
	procGlobalFree                = kernel32.NewProc("GlobalFree")
	procGlobalLock                = kernel32.NewProc("GlobalLock")
	procGlobalUnlock              = kernel32.NewProc("GlobalUnlock")
	procRtlMoveMemory             = kernel32.NewProc("RtlMoveMemory")
	procDwmSetWindowAttribute     = dwmapi.NewProc("DwmSetWindowAttribute")
	procDwmExtendFrameIntoClient  = dwmapi.NewProc("DwmExtendFrameIntoClientArea")
)

const (
	mainWindowClassName = "LuminaTVMainWindowClass"

	wsOverlappedWindow = 0x00CF0000
	wsClipChildren     = 0x02000000
	wsChild            = 0x40000000
	wsVisible          = 0x10000000
	wsPopup            = 0x80000000

	swHide     = 0
	swShow     = 5
	swMinimize = 6
	swMaximize = 3
	swRestore  = 9

	swpNoSize       = 0x0001
	swpNoMove       = 0x0002
	swpNoZOrder     = 0x0004
	swpNoActivate   = 0x0010
	swpFrameChanged = 0x0020

	wmCreate        = 0x0001
	wmMove          = 0x0003
	wmSize          = 0x0005
	wmActivate      = 0x0006
	wmClose         = 0x0010
	wmPaint         = 0x000F
	wmEraseBkgnd    = 0x0014
	wmGetMinMaxInfo = 0x0024
	wmNcCalcSize    = 0x0083
	wmNcHitTest     = 0x0084
	wmMouseMove     = 0x0200
	wmLButtonDown   = 0x0201
	wmTimer         = 0x0113
	wmMouseLeave    = 0x02A3
	wmExitSizeMove  = 0x0232

	wmAppShowWindow       = wmUser + 2
	wmAppQuit             = wmUser + 3
	wmAppFullscreen       = wmUser + 4
	wmAppResetCloseAction = wmUser + 5

	htClient      = 1
	htCaption     = 2
	htLeft        = 10
	htRight       = 11
	htTop         = 12
	htTopLeft     = 13
	htTopRight    = 14
	htBottom      = 15
	htBottomLeft  = 16
	htBottomRight = 17

	smCxFrame        = 32
	smCyFrame        = 33
	smCxPaddedBorder = 92

	gwlStyle = -16

	timerMarqueeID   = 1
	timerMarqueeMs   = 33
	timerLANRefresh  = 2
	timerLANRefreshMs = 15000

	idcArrow = 32512
	idcHand  = 32649

	cfUnicodeText = 13
	gmemMoveable  = 0x0002
)

type paintStruct struct {
	Hdc        uintptr
	FErase     int32
	RcPaint    winRect
	FRestore   int32
	FIncUpdate int32
	Rgb        [32]byte
}

type ncCalcSizeParams struct {
	Rgrc  [3]winRect
	Lppos uintptr
}

type minMaxInfo struct {
	PtReserved     winPoint
	PtMaxSize      winPoint
	PtMaxPosition  winPoint
	PtMinTrackSize winPoint
	PtMaxTrackSize winPoint
}

type monitorInfo struct {
	CbSize    uint32
	RcMonitor winRect
	RcWork    winRect
	DwFlags   uint32
}

type dwmMargins struct {
	CxLeftWidth    int32
	CxRightWidth   int32
	CyTopHeight    int32
	CyBottomHeight int32
}

type trackMouseEventStruct struct {
	CbSize      uint32
	DwFlags     uint32
	HwndTrack   uintptr
	DwHoverTime uint32
}

type winSize struct {
	Cx, Cy int32
}

type nativeWinApp struct {
	hwnd        uintptr
	webHostHwnd uintptr
	chromium    *edge.Chromium
	iconBig     uintptr
	iconSmall   uintptr

	cfg        appConfig
	port       int
	url        string
	iniPath    string
	version    string
	proxy      string

	lanEnabled   bool
	lanURL       string
	marqueeOff   int32
	marqueeHover bool
	copiedUntil  time.Time

	hoverBtn        int // 0=none, 1=min, 2=max, 3=close
	tracking        bool
	trayOwned       bool
	fullscreen      bool
	savedStyle      uint32
	savedRect       winRect
	quitting        bool
	closeDialogOpen bool
	closeDialogHwnd uintptr

	popupCmdMu sync.Mutex
	popupCmds  []popupCommand
}

var activeNativeApp *nativeWinApp

func initDPIAwareness() {
	if procSetProcessDpiAwareCtx.Find() == nil {
		// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
		r, _, _ := procSetProcessDpiAwareCtx.Call(^uintptr(3))
		if r != 0 {
			return
		}
	}
	if procSetProcessDPIAware.Find() == nil {
		procSetProcessDPIAware.Call()
	}
}

func hasWebView2Runtime() bool {
	const webViewClientGUID = `{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`
	const hklm = 0x80000002
	checks := []struct {
		hive uint32
		path string
	}{
		{hklm, `SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\` + webViewClientGUID},
		{hklm, `SOFTWARE\Microsoft\EdgeUpdate\Clients\` + webViewClientGUID},
		{hkeyCurrentUser, `Software\Microsoft\EdgeUpdate\Clients\` + webViewClientGUID},
	}
	for _, c := range checks {
		if h, err := regOpenKey(c.hive, c.path); err == nil {
			pv, ok := regQueryString(h, "pv")
			regCloseKey(h)
			if ok && strings.TrimSpace(pv) != "" && pv != "0.0.0.0" {
				return true
			}
		}
	}
	if pf := os.Getenv("ProgramFiles(x86)"); pf != "" {
		if st, err := os.Stat(filepath.Join(pf, "Microsoft", "EdgeWebView", "Application")); err == nil && st.IsDir() {
			return true
		}
	}
	return false
}

func focusRunningNativeWindow() bool {
	if procFindWindowW.Find() != nil {
		return false
	}
	cls, err := syscall.UTF16PtrFromString(mainWindowClassName)
	if err != nil {
		return false
	}
	hwnd, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(cls)), 0)
	if hwnd == 0 {
		return false
	}
	procPostMessageW.Call(hwnd, wmAppShowWindow, 0, 0)
	return true
}

func windowDPI(hwnd uintptr) int {
	if hwnd != 0 && procGetDpiForWindow.Find() == nil {
		d, _, _ := procGetDpiForWindow.Call(hwnd)
		if d >= 72 && d <= 480 {
			return int(d)
		}
	}
	return 96
}

func scalePx(px, dpi int) int {
	return (px*dpi + 48) / 96
}

func frameBorderMetrics(dpi int) (int32, int32) {
	if procGetSystemMetricsForDpi.Find() == nil {
		cx, _, _ := procGetSystemMetricsForDpi.Call(smCxFrame, uintptr(dpi))
		cy, _, _ := procGetSystemMetricsForDpi.Call(smCyFrame, uintptr(dpi))
		pad, _, _ := procGetSystemMetricsForDpi.Call(smCxPaddedBorder, uintptr(dpi))
		return int32(cx + pad), int32(cy + pad)
	}
	cx, _, _ := procGetSystemMetrics.Call(smCxFrame)
	cy, _, _ := procGetSystemMetrics.Call(smCyFrame)
	pad, _, _ := procGetSystemMetrics.Call(smCxPaddedBorder)
	return int32(cx + pad), int32(cy + pad)
}

func colorRef(r, g, b byte) uintptr {
	return uintptr(uint32(r) | (uint32(g) << 8) | (uint32(b) << 16))
}

func copyTextToClipboard(hwnd uintptr, text string) bool {
	u16, err := syscall.UTF16FromString(text)
	if err != nil || len(u16) == 0 {
		return false
	}
	bytesLen := uintptr(len(u16) * 2)
	hMem, _, _ := procGlobalAlloc.Call(gmemMoveable, bytesLen)
	if hMem == 0 {
		return false
	}
	ptr, _, _ := procGlobalLock.Call(hMem)
	if ptr == 0 {
		procGlobalFree.Call(hMem)
		return false
	}
	procRtlMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&u16[0])), bytesLen)
	procGlobalUnlock.Call(hMem)

	ok, _, _ := procOpenClipboard.Call(hwnd)
	if ok == 0 {
		procGlobalFree.Call(hMem)
		return false
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	res, _, _ := procSetClipboardData.Call(cfUnicodeText, hMem)
	if res == 0 {
		procGlobalFree.Call(hMem)
		return false
	}
	return true
}

func loadAppIcons() (bigIcon uintptr, smallIcon uintptr) {
	if exePath, err := os.Executable(); err == nil {
		if exeU16, err := syscall.UTF16PtrFromString(exePath); err == nil {
			var b, s uintptr
			n, _, _ := procExtractIconExW.Call(
				uintptr(unsafe.Pointer(exeU16)), 0,
				uintptr(unsafe.Pointer(&b)), uintptr(unsafe.Pointer(&s)), 1,
			)
			if n > 0 && (b != 0 || s != 0) {
				if b == 0 {
					b = s
				}
				if s == 0 {
					s = b
				}
				return b, s
			}
		}
		icoPath := filepath.Join(filepath.Dir(exePath), "LuminaTV.ico")
		if u16, err := syscall.UTF16PtrFromString(icoPath); err == nil {
			const (
				imageIcon      = 1
				lrLoadFromFile = 0x0010
			)
			b, _, _ := procLoadImageW.Call(0, uintptr(unsafe.Pointer(u16)), imageIcon, 32, 32, lrLoadFromFile)
			s, _, _ := procLoadImageW.Call(0, uintptr(unsafe.Pointer(u16)), imageIcon, 20, 20, lrLoadFromFile)
			if b != 0 || s != 0 {
				if b == 0 {
					b = s
				}
				if s == 0 {
					s = b
				}
				return b, s
			}
		}
	}
	fallback := loadBrandTrayIcon()
	return fallback, fallback
}

func (a *nativeWinApp) titleBarHeight() int {
	if a.fullscreen {
		return 0
	}
	return scalePx(38, windowDPI(a.hwnd))
}

func (a *nativeWinApp) layoutRects() (w, h, titleH int, btnMin, btnMax, btnClose, pill winRect, hasPill bool) {
	var rc winRect
	procGetClientRect.Call(a.hwnd, uintptr(unsafe.Pointer(&rc)))
	w = int(rc.Right - rc.Left)
	h = int(rc.Bottom - rc.Top)
	titleH = a.titleBarHeight()
	if titleH <= 0 || w <= 0 {
		return
	}
	dpi := windowDPI(a.hwnd)
	btnW := scalePx(46, dpi)
	btnClose = winRect{Left: int32(w - btnW), Top: 0, Right: int32(w), Bottom: int32(titleH)}
	btnMax = winRect{Left: int32(w - 2*btnW), Top: 0, Right: int32(w - btnW), Bottom: int32(titleH)}
	btnMin = winRect{Left: int32(w - 3*btnW), Top: 0, Right: int32(w - 2*btnW), Bottom: int32(titleH)}

	if a.lanEnabled && a.lanURL != "" {
		leftEnd := scalePx(205, dpi)
		gap := scalePx(14, dpi)
		pLeft := leftEnd + gap
		pRight := int(btnMin.Left) - gap
		if pRight-pLeft >= scalePx(190, dpi) {
			vPad := scalePx(6, dpi)
			pill = winRect{
				Left:   int32(pLeft),
				Top:    int32(vPad),
				Right:  int32(pRight),
				Bottom: int32(titleH - vPad),
			}
			hasPill = true
		}
	}
	return
}

func ptInRect(rc winRect, x, y int32) bool {
	return x >= rc.Left && x < rc.Right && y >= rc.Top && y < rc.Bottom
}

func (a *nativeWinApp) refreshLANAddress() {
	if !a.lanEnabled {
		a.lanURL = ""
		return
	}
	ip := localLANIP()
	if ip == "" || ip == "127.0.0.1" {
		a.lanURL = ""
		return
	}
	a.lanURL = fmt.Sprintf("http://%s:%d", ip, a.port)
}

func (a *nativeWinApp) marqueeText() (string, bool) {
	if time.Now().Before(a.copiedUntil) && a.lanURL != "" {
		return fmt.Sprintf("✓ 已复制局域网访问地址 %s", a.lanURL), true
	}
	return fmt.Sprintf("局域网共享已开启 · 局域网用户可通过 %s 访问（点击复制）", a.lanURL), false
}

func (a *nativeWinApp) syncChildBounds() {
	if a.webHostHwnd == 0 {
		return
	}
	var rc winRect
	procGetClientRect.Call(a.hwnd, uintptr(unsafe.Pointer(&rc)))
	w := int(rc.Right - rc.Left)
	h := int(rc.Bottom - rc.Top)
	titleH := a.titleBarHeight()
	childH := h - titleH
	if childH < 0 {
		childH = 0
	}
	procSetWindowPos.Call(
		a.webHostHwnd, 0,
		0, uintptr(titleH), uintptr(w), uintptr(childH),
		swpNoZOrder|swpNoActivate,
	)
	if a.chromium != nil {
		a.chromium.Resize()
	}
}

func (a *nativeWinApp) paintTitleBar(hdc uintptr) {
	w, _, titleH, btnMin, btnMax, btnClose, pill, hasPill := a.layoutRects()
	if titleH <= 0 || w <= 0 {
		return
	}
	dpi := windowDPI(a.hwnd)

	memDC, _, _ := procCreateCompatibleDC.Call(hdc)
	if memDC == 0 {
		return
	}
	defer procDeleteDC.Call(memDC)
	bmp, _, _ := procCreateCompatibleBitmap.Call(hdc, uintptr(w), uintptr(titleH))
	if bmp == 0 {
		return
	}
	defer procDeleteObject.Call(bmp)
	oldBmp, _, _ := procSelectObject.Call(memDC, bmp)
	defer procSelectObject.Call(memDC, oldBmp)

	// 背景 & 1px 底部分隔线
	bgBrush, _, _ := procCreateSolidBrush.Call(colorRef(15, 20, 32)) // #0F1420
	fullRc := winRect{0, 0, int32(w), int32(titleH)}
	procFillRect.Call(memDC, uintptr(unsafe.Pointer(&fullRc)), bgBrush)
	procDeleteObject.Call(bgBrush)

	sepBrush, _, _ := procCreateSolidBrush.Call(colorRef(30, 41, 59)) // #1E293B
	sepRc := winRect{0, int32(titleH - 1), int32(w), int32(titleH)}
	procFillRect.Call(memDC, uintptr(unsafe.Pointer(&sepRc)), sepBrush)
	procDeleteObject.Call(sepBrush)

	procSetBkMode.Call(memDC, 1) // TRANSPARENT

	// 左侧图标 + 品牌标题 + 版本号
	iconSz := scalePx(18, dpi)
	iconX := scalePx(12, dpi)
	iconY := (titleH - iconSz) / 2
	if a.iconSmall != 0 {
		procDrawIconEx.Call(memDC, uintptr(iconX), uintptr(iconY), a.iconSmall, uintptr(iconSz), uintptr(iconSz), 0, 0, 3)
	}

	fontFace, _ := syscall.UTF16PtrFromString("Microsoft YaHei UI")
	titleFont, _, _ := procCreateFontW.Call(
		^uintptr(scalePx(13, dpi)-1), 0, 0, 0, 600, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(fontFace)),
	)
	smallFont, _, _ := procCreateFontW.Call(
		^uintptr(scalePx(11, dpi)-1), 0, 0, 0, 400, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(fontFace)),
	)
	if titleFont != 0 {
		defer procDeleteObject.Call(titleFont)
	}
	if smallFont != 0 {
		defer procDeleteObject.Call(smallFont)
	}

	oldFont, _, _ := procSelectObject.Call(memDC, titleFont)
	defer procSelectObject.Call(memDC, oldFont)

	titleStr := "光影 · LuminaTV"
	if tU16, err := syscall.UTF16FromString(titleStr); err == nil {
		procSetTextColor.Call(memDC, colorRef(248, 250, 252))
		tx := int32(iconX + iconSz + scalePx(8, dpi))
		tRc := winRect{Left: tx, Top: 0, Right: int32(tx + int32(scalePx(135, dpi))), Bottom: int32(titleH)}
		procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&tU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&tRc)), 0x20|0x04) // DT_SINGLELINE|DT_VCENTER
	}
	if a.version != "" && smallFont != 0 {
		procSelectObject.Call(memDC, smallFont)
		procSetTextColor.Call(memDC, colorRef(148, 163, 184))
		vStr := "v" + a.version
		if vU16, err := syscall.UTF16FromString(vStr); err == nil {
			vx := int32(iconX + iconSz + scalePx(126, dpi))
			vRc := winRect{Left: vx, Top: int32(scalePx(1, dpi)), Right: vx + int32(scalePx(56, dpi)), Bottom: int32(titleH)}
			procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&vU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&vRc)), 0x20|0x04)
		}
	}

	// 中间：开启局域网共享时横向滚动提示地址
	if hasPill && smallFont != 0 {
		pillFillCol := colorRef(22, 32, 51)
		pillBorderCol := colorRef(40, 55, 80)
		if a.marqueeHover {
			pillFillCol = colorRef(28, 42, 66)
			pillBorderCol = colorRef(245, 158, 11) // 微琥珀描边提示可点击复制
		}
		pBrush, _, _ := procCreateSolidBrush.Call(pillFillCol)
		pPen, _, _ := procCreatePen.Call(0, 1, pillBorderCol)
		oldBr, _, _ := procSelectObject.Call(memDC, pBrush)
		oldPn, _, _ := procSelectObject.Call(memDC, pPen)
		rad := scalePx(12, dpi)
		procRoundRect.Call(memDC, uintptr(pill.Left), uintptr(pill.Top), uintptr(pill.Right), uintptr(pill.Bottom), uintptr(rad), uintptr(rad))
		procSelectObject.Call(memDC, oldBr)
		procSelectObject.Call(memDC, oldPn)
		procDeleteObject.Call(pBrush)
		procDeleteObject.Call(pPen)

		// 状态圆点（绿 / 复制完成青蓝）
		dotR := scalePx(4, dpi)
		dotCX := int(pill.Left) + scalePx(12, dpi)
		dotCY := int(pill.Top+pill.Bottom) / 2
		dotCol := colorRef(34, 197, 94)
		txtCol := colorRef(226, 232, 240)
		msg, isCopied := a.marqueeText()
		if isCopied {
			dotCol = colorRef(56, 189, 248)
			txtCol = colorRef(125, 211, 252)
		}
		dBrush, _, _ := procCreateSolidBrush.Call(dotCol)
		dPen, _, _ := procCreatePen.Call(0, 1, dotCol)
		oldDBr, _, _ := procSelectObject.Call(memDC, dBrush)
		oldDPn, _, _ := procSelectObject.Call(memDC, dPen)
		procRoundRect.Call(memDC, uintptr(dotCX-dotR), uintptr(dotCY-dotR), uintptr(dotCX+dotR), uintptr(dotCY+dotR), uintptr(dotR*2), uintptr(dotR*2))
		procSelectObject.Call(memDC, oldDBr)
		procSelectObject.Call(memDC, oldDPn)
		procDeleteObject.Call(dBrush)
		procDeleteObject.Call(dPen)

		// 裁剪到胶囊内部并横向滚动绘制文字
		procSelectObject.Call(memDC, smallFont)
		procSetTextColor.Call(memDC, txtCol)
		clipL := int(pill.Left) + scalePx(22, dpi)
		clipR := int(pill.Right) - scalePx(10, dpi)
		clipW := clipR - clipL
		if clipW > 20 {
			saved, _, _ := procSaveDC.Call(memDC)
			procIntersectClipRect.Call(memDC, uintptr(clipL), uintptr(pill.Top), uintptr(clipR), uintptr(pill.Bottom))
			if mU16, err := syscall.UTF16FromString(msg); err == nil {
				var sz winSize
				charLen := len(mU16) - 1
				procGetTextExtentPoint32W.Call(memDC, uintptr(unsafe.Pointer(&mU16[0])), uintptr(charLen), uintptr(unsafe.Pointer(&sz)))
				textW := int(sz.Cx)
				gapW := scalePx(64, dpi)
				if isCopied || textW <= clipW {
					// 居中显示完整文案，或在宽度足够时从左向右微幅来回/无缝滚动：
					// 用户明确希望横向滚动，正常局域网提示即使短于胶囊也做无缝左向滚动！
					if isCopied {
						dRc := winRect{Left: int32(clipL), Top: pill.Top, Right: int32(clipR), Bottom: pill.Bottom}
						procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&mU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&dRc)), 0x20|0x04|0x01)
					} else {
						period := textW + gapW
						if period < clipW+gapW {
							period = clipW + gapW
						}
						off := int(a.marqueeOff) % period
						x1 := clipL - off
						dRc1 := winRect{Left: int32(x1), Top: pill.Top, Right: int32(x1 + textW + 8), Bottom: pill.Bottom}
						procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&mU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&dRc1)), 0x20|0x04|0x100)
						x2 := x1 + period
						if x2 < clipR {
							dRc2 := winRect{Left: int32(x2), Top: pill.Top, Right: int32(x2 + textW + 8), Bottom: pill.Bottom}
							procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&mU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&dRc2)), 0x20|0x04|0x100)
						}
					}
				} else {
					period := textW + gapW
					off := int(a.marqueeOff) % period
					x1 := clipL - off
					dRc1 := winRect{Left: int32(x1), Top: pill.Top, Right: int32(x1 + textW + 8), Bottom: pill.Bottom}
					procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&mU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&dRc1)), 0x20|0x04|0x100)
					x2 := x1 + period
					if x2 < clipR {
						dRc2 := winRect{Left: int32(x2), Top: pill.Top, Right: int32(x2 + textW + 8), Bottom: pill.Bottom}
						procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&mU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&dRc2)), 0x20|0x04|0x100)
					}
				}
			}
			procRestoreDC.Call(memDC, saved)
		}
	}

	// 右侧最小化 / 最大化 / 关闭按钮（矢量精绘，与独立播放器 WindowControls 尺寸/线宽完全一致）
	zoomed, _, _ := procIsZoomed.Call(a.hwnd)
	btns := []struct {
		id int
		rc winRect
	}{
		{1, btnMin},
		{2, btnMax},
		{3, btnClose},
	}
	strokeW := scalePx(1, dpi)
	if strokeW < 1 {
		strokeW = 1
	}
	iconHalf := scalePx(5, dpi)
	if iconHalf < 4 {
		iconHalf = 4
	}
	for _, b := range btns {
		if a.hoverBtn == b.id {
			hCol := colorRef(30, 41, 59)
			if b.id == 3 {
				hCol = colorRef(232, 17, 35)
			}
			hb, _, _ := procCreateSolidBrush.Call(hCol)
			procFillRect.Call(memDC, uintptr(unsafe.Pointer(&b.rc)), hb)
			procDeleteObject.Call(hb)
		}
		tCol := colorRef(203, 213, 225)
		if a.hoverBtn == b.id {
			tCol = colorRef(255, 255, 255)
		}
		pen, _, _ := procCreatePen.Call(0, uintptr(strokeW), tCol)
		oldPen, _, _ := procSelectObject.Call(memDC, pen)
		cx := int(b.rc.Left+b.rc.Right) / 2
		cy := int(b.rc.Top+b.rc.Bottom) / 2
		switch b.id {
		case 1:
			// 最小化：水平居中 10px 细线
			procMoveToEx.Call(memDC, uintptr(cx-iconHalf), uintptr(cy), 0)
			procLineTo.Call(memDC, uintptr(cx+iconHalf+1), uintptr(cy))
		case 2:
			if zoomed != 0 {
				// 还原：双层错位方框
				off := scalePx(2, dpi)
				if off < 2 {
					off = 2
				}
				x1, y1 := cx-iconHalf, cy-iconHalf+off
				x2, y2 := cx+iconHalf-off, cy+iconHalf
				procMoveToEx.Call(memDC, uintptr(x1), uintptr(y1), 0)
				procLineTo.Call(memDC, uintptr(x2), uintptr(y1))
				procLineTo.Call(memDC, uintptr(x2), uintptr(y2))
				procLineTo.Call(memDC, uintptr(x1), uintptr(y2))
				procLineTo.Call(memDC, uintptr(x1), uintptr(y1))
				// 后层露出的上边与右边
				bx1, by1 := x1+off, y1-off
				bx2, by2 := x2+off, y2-off
				procMoveToEx.Call(memDC, uintptr(bx1), uintptr(y1), 0)
				procLineTo.Call(memDC, uintptr(bx1), uintptr(by1))
				procLineTo.Call(memDC, uintptr(bx2), uintptr(by1))
				procLineTo.Call(memDC, uintptr(bx2), uintptr(by2))
				procLineTo.Call(memDC, uintptr(x2), uintptr(by2))
			} else {
				// 最大化：标准 10x10 空心方框
				x1, y1 := cx-iconHalf, cy-iconHalf
				x2, y2 := cx+iconHalf, cy+iconHalf
				procMoveToEx.Call(memDC, uintptr(x1), uintptr(y1), 0)
				procLineTo.Call(memDC, uintptr(x2), uintptr(y1))
				procLineTo.Call(memDC, uintptr(x2), uintptr(y2))
				procLineTo.Call(memDC, uintptr(x1), uintptr(y2))
				procLineTo.Call(memDC, uintptr(x1), uintptr(y1))
			}
		case 3:
			// 关闭：标准 10x10 居中对角线 ×
			procMoveToEx.Call(memDC, uintptr(cx-iconHalf), uintptr(cy-iconHalf), 0)
			procLineTo.Call(memDC, uintptr(cx+iconHalf+1), uintptr(cy+iconHalf+1))
			procMoveToEx.Call(memDC, uintptr(cx+iconHalf), uintptr(cy-iconHalf), 0)
			procLineTo.Call(memDC, uintptr(cx-iconHalf-1), uintptr(cy+iconHalf+1))
		}
		procSelectObject.Call(memDC, oldPen)
		procDeleteObject.Call(pen)
	}

	procBitBlt.Call(hdc, 0, 0, uintptr(w), uintptr(titleH), memDC, 0, 0, 0x00CC0020) // SRCCOPY
}

func (a *nativeWinApp) saveCurrentWindowState() {
	if a.hwnd == 0 || a.fullscreen {
		return
	}
	zoomed, _, _ := procIsZoomed.Call(a.hwnd)
	iconic, _, _ := procIsIconic.Call(a.hwnd)
	vis, _, _ := procIsWindowVisible.Call(a.hwnd)
	if zoomed != 0 || iconic != 0 || vis == 0 {
		return
	}
	var rc winRect
	if ok, _, _ := procGetWindowRect.Call(a.hwnd, uintptr(unsafe.Pointer(&rc))); ok != 0 {
		w := int(rc.Right - rc.Left)
		h := int(rc.Bottom - rc.Top)
		if w >= 640 && h >= 480 {
			saveWindowState(windowState{X: int(rc.Left), Y: int(rc.Top), Width: w, Height: h})
		}
	}
}

func (a *nativeWinApp) showAndFocus() {
	if a.hwnd == 0 {
		return
	}
	iconic, _, _ := procIsIconic.Call(a.hwnd)
	if iconic != 0 {
		procShowWindow.Call(a.hwnd, swRestore)
	} else {
		procShowWindow.Call(a.hwnd, swShow)
	}
	procSetForegroundWindow.Call(a.hwnd)
	a.refreshLANAddress()
	procSetTimer.Call(a.hwnd, timerMarqueeID, timerMarqueeMs, 0)
	if a.chromium != nil {
		_ = a.chromium.Show()
		a.chromium.Focus()
	}
	if a.closeDialogOpen && a.closeDialogHwnd != 0 {
		procSetForegroundWindow.Call(a.closeDialogHwnd)
	}
	procInvalidateRect.Call(a.hwnd, 0, 0)
}

func (a *nativeWinApp) hideToTray() {
	a.saveCurrentWindowState()
	procKillTimer.Call(a.hwnd, timerMarqueeID)
	if a.chromium != nil {
		// 先通知主界面正准备隐藏到托盘（若有音乐/视频播放可自动接管到独立窗口），再暂停主窗内残留音视频；
		// 已弹出的独立播放器窗口（HWND 顶级独立）不受影响，继续播放。
		a.chromium.Eval("try{window.dispatchEvent(new CustomEvent('lumina:main-hiding'));document.querySelectorAll('video,audio').forEach(el=>el.pause())}catch(e){}")
	}
	procShowWindow.Call(a.hwnd, swHide)
}

func (a *nativeWinApp) setFullscreen(enter bool) {
	if a.hwnd == 0 || a.fullscreen == enter {
		return
	}
	const gwlStyleIndex = ^uintptr(15) // -16 (GWL_STYLE)
	if enter {
		style, _, _ := procGetWindowLongW.Call(a.hwnd, gwlStyleIndex)
		a.savedStyle = uint32(style)
		procGetWindowRect.Call(a.hwnd, uintptr(unsafe.Pointer(&a.savedRect)))
		a.fullscreen = true
		newStyle := (a.savedStyle &^ wsOverlappedWindow) | wsPopup | wsVisible
		procSetWindowLongW.Call(a.hwnd, gwlStyleIndex, uintptr(newStyle))
		const monitorDefaultToNearest = 2
		hMon, _, _ := procMonitorFromWindow.Call(a.hwnd, monitorDefaultToNearest)
		var mi monitorInfo
		mi.CbSize = uint32(unsafe.Sizeof(mi))
		if ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi))); ok != 0 {
			mRc := mi.RcMonitor
			procSetWindowPos.Call(
				a.hwnd, 0,
				uintptr(mRc.Left), uintptr(mRc.Top),
				uintptr(mRc.Right-mRc.Left), uintptr(mRc.Bottom-mRc.Top),
				swpNoZOrder|swpFrameChanged,
			)
		}
	} else {
		a.fullscreen = false
		if a.savedStyle != 0 {
			procSetWindowLongW.Call(a.hwnd, gwlStyleIndex, uintptr(a.savedStyle))
		}
		procSetWindowPos.Call(
			a.hwnd, 0,
			uintptr(a.savedRect.Left), uintptr(a.savedRect.Top),
			uintptr(a.savedRect.Right-a.savedRect.Left), uintptr(a.savedRect.Bottom-a.savedRect.Top),
			swpNoZOrder|swpFrameChanged,
		)
	}
	a.syncChildBounds()
	procInvalidateRect.Call(a.hwnd, 0, 0)
}

func nativeWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	a := activeNativeApp
	if a == nil || a.hwnd != hwnd {
		if msg == wmCreate {
			r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
			return r
		}
		r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
		return r
	}

	switch msg {
	case wmNcCalcSize:
		if wParam != 0 && lParam != 0 && !a.fullscreen {
			var params ncCalcSizeParams
			procRtlMoveMemory.Call(uintptr(unsafe.Pointer(&params)), lParam, unsafe.Sizeof(params))
			fx, fy := frameBorderMetrics(windowDPI(hwnd))
			params.Rgrc[0].Left += fx
			params.Rgrc[0].Right -= fx
			params.Rgrc[0].Bottom -= fy
			zoomed, _, _ := procIsZoomed.Call(hwnd)
			if zoomed != 0 {
				params.Rgrc[0].Top += fy
			}
			procRtlMoveMemory.Call(lParam, uintptr(unsafe.Pointer(&params)), unsafe.Sizeof(params))
			return 0
		}
	case wmGetMinMaxInfo:
		if lParam != 0 {
			var mmi minMaxInfo
			procRtlMoveMemory.Call(uintptr(unsafe.Pointer(&mmi)), lParam, unsafe.Sizeof(mmi))
			dpi := windowDPI(hwnd)
			mmi.PtMinTrackSize.X = int32(scalePx(780, dpi))
			mmi.PtMinTrackSize.Y = int32(scalePx(520, dpi))
			procRtlMoveMemory.Call(lParam, uintptr(unsafe.Pointer(&mmi)), unsafe.Sizeof(mmi))
			return 0
		}
	case wmNcHitTest:
		if a.fullscreen {
			return htClient
		}
		sx := int32(int16(lParam & 0xffff))
		sy := int32(int16((lParam >> 16) & 0xffff))
		pt := winPoint{X: sx, Y: sy}
		procScreenToClient.Call(hwnd, uintptr(unsafe.Pointer(&pt)))
		w, h, titleH, btnMin, btnMax, btnClose, pill, hasPill := a.layoutRects()
		zoomed, _, _ := procIsZoomed.Call(hwnd)
		if zoomed == 0 {
			edgePx := int32(scalePx(6, windowDPI(hwnd)))
			onL := pt.X < edgePx
			onR := pt.X >= int32(w)-edgePx
			onT := pt.Y < edgePx
			onB := pt.Y >= int32(h)-edgePx
			switch {
			case onT && onL:
				return htTopLeft
			case onT && onR:
				return htTopRight
			case onB && onL:
				return htBottomLeft
			case onB && onR:
				return htBottomRight
			case onT:
				return htTop
			case onB:
				return htBottom
			case onL:
				return htLeft
			case onR:
				return htRight
			}
		}
		if pt.Y >= 0 && pt.Y < int32(titleH) {
			if ptInRect(btnMin, pt.X, pt.Y) || ptInRect(btnMax, pt.X, pt.Y) || ptInRect(btnClose, pt.X, pt.Y) {
				return htClient
			}
			if hasPill && ptInRect(pill, pt.X, pt.Y) {
				return htClient
			}
			return htCaption
		}
		return htClient
	case wmMouseMove:
		x := int32(int16(lParam & 0xffff))
		y := int32(int16((lParam >> 16) & 0xffff))
		if !a.tracking {
			tme := trackMouseEventStruct{
				CbSize:    uint32(unsafe.Sizeof(trackMouseEventStruct{})),
				DwFlags:   2, // TME_LEAVE
				HwndTrack: hwnd,
			}
			procTrackMouseEvent.Call(uintptr(unsafe.Pointer(&tme)))
			a.tracking = true
		}
		_, _, _, btnMin, btnMax, btnClose, pill, hasPill := a.layoutRects()
		newBtn := 0
		switch {
		case ptInRect(btnMin, x, y):
			newBtn = 1
		case ptInRect(btnMax, x, y):
			newBtn = 2
		case ptInRect(btnClose, x, y):
			newBtn = 3
		}
		newPillHover := hasPill && ptInRect(pill, x, y)
		if newBtn != a.hoverBtn || newPillHover != a.marqueeHover {
			a.hoverBtn = newBtn
			a.marqueeHover = newPillHover
			if newPillHover {
				cur, _, _ := procLoadCursorW.Call(0, idcHand)
				if cur != 0 {
					procSetCursor.Call(cur)
				}
			} else {
				cur, _, _ := procLoadCursorW.Call(0, idcArrow)
				if cur != 0 {
					procSetCursor.Call(cur)
				}
			}
			procInvalidateRect.Call(hwnd, 0, 0)
		}
		return 0
	case wmMouseLeave:
		a.tracking = false
		if a.hoverBtn != 0 || a.marqueeHover {
			a.hoverBtn = 0
			a.marqueeHover = false
			procInvalidateRect.Call(hwnd, 0, 0)
		}
		return 0
	case wmLButtonDown:
		x := int32(int16(lParam & 0xffff))
		y := int32(int16((lParam >> 16) & 0xffff))
		_, _, _, btnMin, btnMax, btnClose, pill, hasPill := a.layoutRects()
		switch {
		case ptInRect(btnMin, x, y):
			procShowWindow.Call(hwnd, swMinimize)
		case ptInRect(btnMax, x, y):
			zoomed, _, _ := procIsZoomed.Call(hwnd)
			if zoomed != 0 {
				procShowWindow.Call(hwnd, swRestore)
			} else {
				procShowWindow.Call(hwnd, swMaximize)
			}
		case ptInRect(btnClose, x, y):
			procPostMessageW.Call(hwnd, wmClose, 0, 0)
		case hasPill && ptInRect(pill, x, y) && a.lanURL != "":
			if copyTextToClipboard(hwnd, a.lanURL) {
				a.copiedUntil = time.Now().Add(2200 * time.Millisecond)
				procInvalidateRect.Call(hwnd, uintptr(unsafe.Pointer(&pill)), 0)
			}
		}
		return 0
	case wmTimer:
		if wParam == timerMarqueeID {
			if !a.fullscreen && !a.marqueeHover && a.lanEnabled && a.lanURL != "" {
				vis, _, _ := procIsWindowVisible.Call(hwnd)
				iconic, _, _ := procIsIconic.Call(hwnd)
				if vis != 0 && iconic == 0 {
					a.marqueeOff++
					_, _, _, _, _, _, pill, hasPill := a.layoutRects()
					if hasPill {
						procInvalidateRect.Call(hwnd, uintptr(unsafe.Pointer(&pill)), 0)
					}
				}
			}
			return 0
		}
		if wParam == timerLANRefresh {
			prev := a.lanURL
			a.refreshLANAddress()
			if a.lanURL != prev {
				procInvalidateRect.Call(hwnd, 0, 0)
			}
			return 0
		}
	case wmEraseBkgnd:
		return 1
	case wmPaint:
		var ps paintStruct
		hdc, _, _ := procBeginPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		if hdc != 0 {
			a.paintTitleBar(hdc)
			procEndPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		}
		return 0
	case wmSize:
		a.syncChildBounds()
		procInvalidateRect.Call(hwnd, 0, 0)
		return 0
	case wmMove:
		if a.chromium != nil {
			_ = a.chromium.NotifyParentWindowPositionChanged()
		}
		return 0
	case wmExitSizeMove:
		a.saveCurrentWindowState()
		return 0
	case wmActivate:
		if wParam != 0 && a.chromium != nil {
			a.chromium.Focus()
		}
	case wmTrayCallback:
		switch lParam {
		case wmLButtonUp, wmLButtonDblClk:
			a.showAndFocus()
		case wmRButtonUp:
			showTrayMenu(hwnd)
		}
		return 0
	case wmCommand:
		switch wParam & 0xffff {
		case cmdTrayOpen:
			a.showAndFocus()
		case cmdTrayLAN:
			if activeTrayActions.onLAN != nil {
				go activeTrayActions.onLAN()
			}
		case cmdTrayFirewall:
			if activeTrayActions.onFirewall != nil {
				go activeTrayActions.onFirewall()
			}
		case cmdTrayUpdate:
			if activeTrayActions.onUpdate != nil {
				go activeTrayActions.onUpdate()
			}
		case cmdTrayResetAsk:
			if activeTrayActions.onReset != nil {
				go activeTrayActions.onReset()
			}
		case cmdTrayExit:
			a.quitting = true
			a.saveCurrentWindowState()
			procDestroyWindow.Call(hwnd)
		}
		return 0
	case wmAppShowWindow:
		a.showAndFocus()
		return 0
	case wmAppFullscreen:
		a.setFullscreen(wParam != 0)
		return 0
	case wmAppResetCloseAction:
		a.cfg.CloseAction = "ask"
		return 0
	case wmAppPopupCmd:
		a.drainPopupCmds()
		return 0
	case wmAppQuit:
		a.quitting = true
		if a.closeDialogOpen && a.closeDialogHwnd != 0 {
			procPostMessageW.Call(a.closeDialogHwnd, wmAppForceCloseDialog, 0, 0)
		}
		procDestroyWindow.Call(hwnd)
		return 0
	case wmClose:
		if a.quitting || !a.trayOwned {
			a.quitting = true
			a.saveCurrentWindowState()
			procDestroyWindow.Call(hwnd)
			return 0
		}
		if a.closeDialogOpen {
			if a.closeDialogHwnd != 0 {
				procSetForegroundWindow.Call(a.closeDialogHwnd)
			}
			return 0
		}
		action := a.cfg.CloseAction
		if action == "ask" {
			a.hoverBtn = 0
			procInvalidateRect.Call(hwnd, 0, 0)
			a.closeDialogOpen = true
			res := showCloseConfirmDialog(hwnd, a.iconSmall, &a.closeDialogHwnd)
			a.closeDialogOpen = false
			out := resolveCloseOutcome(res.Action, res.Checked)
			if out.PersistAction != "" {
				persistCloseAction(a.iniPath, out.PersistAction)
			}
			if out.InMemoryAction != "" {
				a.cfg.CloseAction = out.InMemoryAction
			}
			action = out.Action
		}
		if action == "cancel" {
			if a.chromium != nil {
				a.chromium.Focus()
			}
			return 0
		}
		if action == "tray" {
			logf("用户选择最小化到托盘继续运行（原生窗口隐藏）")
			a.hideToTray()
			return 0
		}
		a.quitting = true
		a.saveCurrentWindowState()
		procDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		a.closeAllPopups()
		procKillTimer.Call(hwnd, timerMarqueeID)
		procKillTimer.Call(hwnd, timerLANRefresh)
		procPostQuitMessage.Call(0)
		return 0
	}

	r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return r
}

// runNativeDesktopApp 启动 Windows 原生 WebView2 桌面应用窗体（内置暗色标题栏、局域网跑马灯与托盘）。
// 若目标机器缺少 WebView2 Runtime 或初始化失败，返回 false 以便自动回退到 Edge --app / 默认浏览器。
func runNativeDesktopApp(cfg appConfig, port int, url, iniPath, currentVer, proxy string, procDone <-chan error) bool {
	if !hasWebView2Runtime() {
		logf("未检测到 Microsoft Edge WebView2 Runtime，回退外部应用模式")
		return false
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	initDPIAwareness()

	iconBig, iconSmall := loadAppIcons()
	app := &nativeWinApp{
		cfg:        cfg,
		port:       port,
		url:        url,
		iniPath:    iniPath,
		version:    currentVer,
		proxy:      proxy,
		lanEnabled: cfg.LAN,
		trayOwned:  procDone != nil,
		iconBig:    iconBig,
		iconSmall:  iconSmall,
	}
	app.refreshLANAddress()
	activeNativeApp = app
	defer func() { activeNativeApp = nil }()

	classPtr, _ := syscall.UTF16PtrFromString(mainWindowClassName)
	titlePtr, _ := syscall.UTF16PtrFromString("光影 · LuminaTV")
	wc := wndClassEx{
		CbSize:        uint32(unsafe.Sizeof(wndClassEx{})),
		LpfnWndProc:   syscall.NewCallback(nativeWndProc),
		LpszClassName: classPtr,
		HIcon:         app.iconBig,
		HIconSm:       app.iconSmall,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	ws := loadWindowState()
	hwnd, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(classPtr)),
		uintptr(unsafe.Pointer(titlePtr)),
		wsOverlappedWindow|wsClipChildren,
		uintptr(ws.X), uintptr(ws.Y), uintptr(ws.Width), uintptr(ws.Height),
		0, 0, 0, 0,
	)
	if hwnd == 0 {
		logf("CreateWindowExW 主窗体失败，回退外部模式")
		return false
	}
	app.hwnd = hwnd

	// 开启 Win10/11 深色边框与原生阴影
	if procDwmSetWindowAttribute.Find() == nil {
		dark := uint32(1)
		procDwmSetWindowAttribute.Call(hwnd, 20, uintptr(unsafe.Pointer(&dark)), 4)
	}
	if procDwmExtendFrameIntoClient.Find() == nil {
		m := dwmMargins{CyTopHeight: 1}
		procDwmExtendFrameIntoClient.Call(hwnd, uintptr(unsafe.Pointer(&m)))
	}

	// 子容器承载 WebView2（位于 38px 标题栏正下方，使用深色底刷避免加载瞬间白/灰闪屏）
	darkHostBrush, _, _ := procCreateSolidBrush.Call(colorRef(11, 14, 20))
	if darkHostBrush != 0 {
		defer procDeleteObject.Call(darkHostBrush)
	}
	hostClsPtr, _ := syscall.UTF16PtrFromString("LuminaTVWebHostClass")
	hostWc := wndClassEx{
		CbSize:        uint32(unsafe.Sizeof(wndClassEx{})),
		LpfnWndProc:   syscall.NewCallback(func(h uintptr, m uint32, w, l uintptr) uintptr { r, _, _ := procDefWindowProcW.Call(h, uintptr(m), w, l); return r }),
		HbrBackground: darkHostBrush,
		LpszClassName: hostClsPtr,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&hostWc)))

	emptyPtr, _ := syscall.UTF16PtrFromString("")
	webHost, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(hostClsPtr)),
		uintptr(unsafe.Pointer(emptyPtr)),
		wsChild|wsVisible|wsClipChildren,
		0, 38, uintptr(ws.Width), uintptr(ws.Height-38),
		hwnd, 0, 0, 0,
	)
	if webHost == 0 {
		procDestroyWindow.Call(hwnd)
		logf("创建 WebView2 宿主子窗口失败，回退外部模式")
		return false
	}
	app.webHostHwnd = webHost

	chromium := edge.NewChromium()
	chromium.DataPath = filepath.Join(edgeProfileDir(), "webview2")
	chromium.SetGlobalPermission(edge.CoreWebView2PermissionStateAllow)
	chromium.NavigationCompletedCallback = func(_ *edge.ICoreWebView2, _ *edge.ICoreWebView2NavigationCompletedEventArgs) {
		logf("WebView2 页面加载完成: %s", url)
	}
	chromium.MessageCallback = func(raw string) {
		app.handleWebMessage(raw, hwnd)
	}

	// 必须触发一次 WM_NCCALCSIZE 并布局子窗口后再初始化 WebView2
	procSetWindowPos.Call(hwnd, 0, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoZOrder|swpNoActivate|swpFrameChanged)
	app.syncChildBounds()

	if !chromium.Embed(webHost) {
		procDestroyWindow.Call(hwnd)
		logf("WebView2 Embed 初始化失败，回退外部模式")
		return false
	}
	app.chromium = chromium
	_ = chromium.Show()

	if ctrl := chromium.GetController(); ctrl != nil {
		if ctrl2 := ctrl.GetICoreWebView2Controller2(); ctrl2 != nil {
			_ = ctrl2.PutDefaultBackgroundColor(edge.COREWEBVIEW2_COLOR{A: 255, R: 11, G: 14, B: 20})
		}
	}
	if settings, err := chromium.GetSettings(); err == nil && settings != nil {
		_ = settings.PutIsStatusBarEnabled(false)
		_ = settings.PutAreDefaultContextMenusEnabled(true)
	}

	// 标记桌面原生宿主环境，并监听 HTML5 全屏状态使播放器全屏可覆盖整屏并自动隐藏顶栏
	chromium.Init(`(function(){
		window.__luminaDesktop = true;
		if (window.__luminaWinFsBound) return;
		window.__luminaWinFsBound = true;
		document.addEventListener('fullscreenchange', function () {
			try {
				window.chrome.webview.postMessage(JSON.stringify({
					type: 'fullscreen',
					value: Boolean(document.fullscreenElement)
				}));
			} catch (e) {}
		});
	})();`)

	app.syncChildBounds()
	chromium.Navigate(url)

	// 绑定系统托盘到同一原生窗口（仅在主控服务进程中注册托盘，避免附着已有后台进程时出现双托盘图标）
	if app.trayOwned {
		var nid notifyIconData
		nid.CbSize = uint32(unsafe.Sizeof(nid))
		nid.Hwnd = hwnd
		nid.UID = 1
		nid.UFlags = nifMessage | nifIcon | nifTip
		nid.UCallbackMessage = wmTrayCallback
		nid.HIcon = app.iconSmall
		tip := fmt.Sprintf("光影TV (LuminaTV) - 端口 %d", port)
		if u16, err := syscall.UTF16FromString(tip); err == nil {
			copy(nid.SzTip[:], u16)
		}
		procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid)))
		defer procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&nid)))
	}

	activeTrayActions = trayActions{
		onOpen: func() {
			procPostMessageW.Call(hwnd, wmAppShowWindow, 0, 0)
		},
		onLAN: func() {
			if cfg.LAN {
				ip := localLANIP()
				messageBox(
					fmt.Sprintf("本机访问：http://localhost:%d\n局域网访问：http://%s:%d\n\n同局域网的手机、平板、电视浏览器打开上方地址即可观看。\n若其他设备无法打开，请右键托盘点击「放行 Windows 防火墙端口」。", port, ip, port),
					"光影TV 访问地址",
				)
			} else {
				messageBox(fmt.Sprintf("当前仅限本机访问：http://localhost:%d\n（如需局域网访问，请在 LuminaTV.ini 中设置 lan=true）", port), "光影TV 访问地址")
			}
		},
		onFirewall: func() {
			allowWindowsFirewallPort(port)
		},
		onUpdate: func() {
			checkGitHubUpdate(cfg.UpdateRepo, currentVer, proxy, true)
		},
		onReset: func() {
			persistCloseAction(iniPath, "ask")
			procPostMessageW.Call(hwnd, wmAppResetCloseAction, 0, 0)
			messageBox("已重置为关闭窗口时每次询问。", "光影 · LuminaTV")
		},
	}

	procSetTimer.Call(hwnd, timerMarqueeID, timerMarqueeMs, 0)
	procSetTimer.Call(hwnd, timerLANRefresh, timerLANRefreshMs, 0)

	if procDone != nil {
		go func() {
			<-procDone
			procPostMessageW.Call(hwnd, wmAppQuit, 0, 0)
		}()
	}

	procShowWindow.Call(hwnd, swShow)
	procSetForegroundWindow.Call(hwnd)
	chromium.Focus()
	logf("Windows 原生 WebView2 桌面窗口已启动（局域网滚动条: %v, %s）", app.lanEnabled, app.lanURL)

	var m winMsg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
	return true
}
