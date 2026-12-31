//go:build windows

package main

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"github.com/jchv/go-webview2/pkg/edge"
)

const (
	popupWindowClassName = "LuminaTVPopupWindowClass"
	popupHostClassName   = "LuminaTVPopupWebHostClass"
	wsExTopmost          = 0x00000008
	wsThickFrame         = 0x00040000
	wsMinimizeBox        = 0x00020000
	wsMaximizeBox        = 0x00010000
	wsPopupFrameless     = wsPopup | wsThickFrame | wsMinimizeBox | wsMaximizeBox | wsClipChildren
	// 音乐条不参与 Windows Aero Snap（拖到屏幕边缘/顶部绝不自动最大化或半屏拉伸变形）
	wsPopupMusic         = wsPopup | wsMinimizeBox | wsClipChildren
	wmSysCommand         = 0x0112
	scSize               = 0xF000
	scMaximize           = 0xF030
	wmNcLButtonDown      = 0x00A1
	wmNcPaint            = 0x0085
	wmNcActivate         = 0x0086
	wmMoving             = 0x0216
	hwndTopmost          = ^uintptr(0) // (HWND)-1
	hwndNoTopmost        = ^uintptr(1) // (HWND)-2
	wmAppPopupCmd        = wmUser + 6
	wmAppPopupFullscreen = wmUser + 7
)

var (
	procSetWindowTextW  = user32.NewProc("SetWindowTextW")
	procMonitorFromRect = user32.NewProc("MonitorFromRect")

	popupClassOnce sync.Once
	popupMu        sync.Mutex
	popupBgBrush   uintptr
	popupByHwnd    = map[uintptr]*nativePopupWin{}
	popupByID      = map[string]*nativePopupWin{}
)

type popupCommand struct {
	Type    string `json:"type"`
	ID      string `json:"id"`
	URL     string `json:"url"`
	Title   string `json:"title"`
	Edge    string `json:"edge"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
	Topmost *bool  `json:"topmost"`
}

type nativePopupWin struct {
	id          string
	hwnd        uintptr
	webHostHwnd uintptr
	chromium    *edge.Chromium
	topmost     bool
	fullscreen  bool
	savedStyle  uint32
	savedRect   winRect
	lastURL     string
}

func registerPopupClass(app *nativeWinApp) {
	popupClassOnce.Do(func() {
		darkBrush, _, _ := procCreateSolidBrush.Call(colorRef(11, 14, 20))
		popupBgBrush = darkBrush
		clsPtr, _ := syscall.UTF16PtrFromString(popupWindowClassName)
		wc := wndClassEx{
			CbSize:        uint32(unsafe.Sizeof(wndClassEx{})),
			LpfnWndProc:   syscall.NewCallback(nativePopupWndProc),
			HbrBackground: darkBrush,
			LpszClassName: clsPtr,
			HIcon:         app.iconBig,
			HIconSm:       app.iconSmall,
		}
		procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

		hostBrush, _, _ := procCreateSolidBrush.Call(colorRef(11, 14, 20))
		hostClsPtr, _ := syscall.UTF16PtrFromString(popupHostClassName)
		hostWc := wndClassEx{
			CbSize:        uint32(unsafe.Sizeof(wndClassEx{})),
			LpfnWndProc:   syscall.NewCallback(func(h uintptr, m uint32, w, l uintptr) uintptr { r, _, _ := procDefWindowProcW.Call(h, uintptr(m), w, l); return r }),
			HbrBackground: hostBrush,
			LpszClassName: hostClsPtr,
		}
		procRegisterClassExW.Call(uintptr(unsafe.Pointer(&hostWc)))
	})
}

func (pw *nativePopupWin) syncChildBounds() {
	if pw == nil || pw.hwnd == 0 || pw.webHostHwnd == 0 {
		return
	}
	var rc winRect
	procGetClientRect.Call(pw.hwnd, uintptr(unsafe.Pointer(&rc)))
	w := int(rc.Right - rc.Left)
	h := int(rc.Bottom - rc.Top)
	if w <= 0 || h <= 0 {
		return
	}
	// 子宿主铺满整个客户区（0 像素外框），彻底消除弹出视频/音乐窗四周的黑边；
	// 视频类弹窗的四边/四角缩放由 WebView2 注入的边缘指针热区转发原生 WM_NCLBUTTONDOWN 实现
	procSetWindowPos.Call(
		pw.webHostHwnd, 0,
		0, 0, uintptr(w), uintptr(h),
		swpNoZOrder|swpNoActivate,
	)
	if pw.chromium != nil {
		pw.chromium.Resize()
	}
}

func nativePopupWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	popupMu.Lock()
	pw := popupByHwnd[hwnd]
	popupMu.Unlock()

	if pw == nil {
		r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
		return r
	}

	switch msg {
	case wmNcCalcSize:
		// 无头无边框窗体：整个窗口区域均为客户端区，最大化时钳位到显示器工作区避免越界
		if wParam != 0 {
			if isZoomed, _, _ := procIsZoomed.Call(hwnd); isZoomed != 0 {
				bx, by := frameBorderMetrics(windowDPI(hwnd))
				p := (*ncCalcSizeParams)(unsafe.Pointer(lParam))
				p.Rgrc[0].Left += bx
				p.Rgrc[0].Top += by
				p.Rgrc[0].Right -= bx
				p.Rgrc[0].Bottom -= by
			}
			return 0
		}
	case wmNcHitTest:
		if pw.fullscreen || pw.id == "music" {
			return htClient
		}
		var rc winRect
		procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
		sx := int32(int16(lParam & 0xFFFF))
		sy := int32(int16((lParam >> 16) & 0xFFFF))
		b := int32(scalePx(6, windowDPI(hwnd)))
		left := sx < rc.Left+b
		right := sx >= rc.Right-b
		top := sy < rc.Top+b
		bottom := sy >= rc.Bottom-b
		switch {
		case top && left:
			return htTopLeft
		case top && right:
			return htTopRight
		case bottom && left:
			return htBottomLeft
		case bottom && right:
			return htBottomRight
		case left:
			return htLeft
		case right:
			return htRight
		case top:
			return htTop
		case bottom:
			return htBottom
		}
		return htClient
	case wmNcPaint:
		// 拦截系统默认非客户区绘制，防止激活/获焦时绘制经典白色焦点框
		return 0
	case wmNcActivate:
		// 返回 1 允许窗口正常切换激活状态，但不交给 DefWindowProc 绘制白色激活边框
		return 1
	case wmEraseBkgnd:
		// 实心暗色刷填充 3px 缩放外框，杜绝 DWM 露白边或透明闪烁
		if wParam != 0 && popupBgBrush != 0 {
			var rc winRect
			procGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
			procFillRect.Call(wParam, uintptr(unsafe.Pointer(&rc)), popupBgBrush)
			return 1
		}
	case wmPaint:
		var ps paintStruct
		hdc, _, _ := procBeginPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		if hdc != 0 && popupBgBrush != 0 {
			var rc winRect
			procGetClientRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
			procFillRect.Call(hdc, uintptr(unsafe.Pointer(&rc)), popupBgBrush)
		}
		procEndPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		return 0
	case wmMoving:
		// Let Windows carry video across the seam, including negative coordinates.
		// Pinning every intermediate rectangle to one monitor prevents crossing.
		const smCMonitors = 80
		if count, _, _ := procGetSystemMetrics.Call(smCMonitors); count > 1 && pw.id != "music" {
			return 0
		}
		// 实时拖拽钳位在显示器工作区内：禁止拖出屏幕可见范围或覆盖 Windows 任务栏
		if lParam != 0 {
			rc := (*winRect)(unsafe.Pointer(lParam))
			const monitorDefaultToNearest = 2
			hMon, _, _ := procMonitorFromRect.Call(lParam, monitorDefaultToNearest)
			var mi monitorInfo
			mi.CbSize = uint32(unsafe.Sizeof(mi))
			if ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi))); ok != 0 {
				nl, nt, nr, nb := clampRectToWorkArea(
					int(rc.Left), int(rc.Top), int(rc.Right), int(rc.Bottom),
					int(mi.RcWork.Left), int(mi.RcWork.Top), int(mi.RcWork.Right), int(mi.RcWork.Bottom),
				)
				rc.Left = int32(nl)
				rc.Top = int32(nt)
				rc.Right = int32(nr)
				rc.Bottom = int32(nb)
			}
			return 1
		}
	case wmSysCommand:
		// 音乐条禁止系统最大化/手动拉伸（防止 Win+Up 或拖到顶边触发 Aero Snap 变形）
		if pw.id == "music" {
			sc := wParam & 0xFFF0
			if sc == scMaximize || sc == scSize {
				return 0
			}
		}
	case wmSize:
		pw.syncChildBounds()
		return 0
	case wmAppPopupFullscreen:
		pw.setFullscreen(wParam != 0)
		return 0
	case wmClose:
		procDestroyWindow.Call(hwnd)
		return 0
	case wmDestroy:
		popupMu.Lock()
		delete(popupByHwnd, hwnd)
		if cur, ok := popupByID[pw.id]; ok && cur == pw {
			delete(popupByID, pw.id)
		}
		popupMu.Unlock()
		return 0
	}

	r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return r
}

func (pw *nativePopupWin) setFullscreen(enter bool) {
	if pw.hwnd == 0 || pw.fullscreen == enter {
		return
	}
	const gwlStyleIndex = ^uintptr(15)
	if enter {
		style, _, _ := procGetWindowLongW.Call(pw.hwnd, gwlStyleIndex)
		pw.savedStyle = uint32(style)
		procGetWindowRect.Call(pw.hwnd, uintptr(unsafe.Pointer(&pw.savedRect)))
		pw.fullscreen = true
		newStyle := (pw.savedStyle &^ wsOverlappedWindow) | wsPopup | wsVisible
		procSetWindowLongW.Call(pw.hwnd, gwlStyleIndex, uintptr(newStyle))
		const monitorDefaultToNearest = 2
		hMon, _, _ := procMonitorFromWindow.Call(pw.hwnd, monitorDefaultToNearest)
		var mi monitorInfo
		mi.CbSize = uint32(unsafe.Sizeof(mi))
		if ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi))); ok != 0 {
			mRc := mi.RcMonitor
			procSetWindowPos.Call(
				pw.hwnd, 0,
				uintptr(mRc.Left), uintptr(mRc.Top),
				uintptr(mRc.Right-mRc.Left), uintptr(mRc.Bottom-mRc.Top),
				swpNoZOrder|swpFrameChanged,
			)
		}
	} else {
		pw.fullscreen = false
		if pw.savedStyle != 0 {
			procSetWindowLongW.Call(pw.hwnd, gwlStyleIndex, uintptr(pw.savedStyle))
		}
		zOrder := hwndNoTopmost
		if pw.topmost {
			zOrder = hwndTopmost
		}
		r := pw.savedRect
		procSetWindowPos.Call(
			pw.hwnd, zOrder,
			uintptr(r.Left), uintptr(r.Top),
			uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top),
			swpFrameChanged,
		)
	}
	pw.syncChildBounds()
}

func (a *nativeWinApp) enqueuePopupCmd(cmd popupCommand) {
	a.popupCmdMu.Lock()
	a.popupCmds = append(a.popupCmds, cmd)
	a.popupCmdMu.Unlock()
	if a.hwnd != 0 {
		procPostMessageW.Call(a.hwnd, wmAppPopupCmd, 0, 0)
	}
}

func (a *nativeWinApp) drainPopupCmds() {
	a.popupCmdMu.Lock()
	cmds := a.popupCmds
	a.popupCmds = nil
	a.popupCmdMu.Unlock()
	for _, cmd := range cmds {
		switch cmd.Type {
		case "open_popup":
			a.openOrUpdatePopup(cmd)
		case "resize_popup":
			a.resizePopup(cmd)
		case "set_topmost":
			a.setPopupTopmost(cmd)
		case "close_popup":
			a.closePopup(cmd.ID)
		case "drag_popup":
			a.dragPopup(cmd.ID)
		case "resize_edge":
			a.resizeEdgePopup(cmd.ID, cmd.Edge)
		case "min_popup":
			a.minPopup(cmd.ID)
		case "toggle_max_popup":
			a.toggleMaxPopup(cmd.ID)
		case "focus_main":
			a.showAndFocus()
		}
	}
}

func (a *nativeWinApp) monitorWorkRect() winRect {
	return workRectForWindow(a.hwnd)
}

func workRectForWindow(hwnd uintptr) winRect {
	const monitorDefaultToNearest = 2
	hMon, _, _ := procMonitorFromWindow.Call(hwnd, monitorDefaultToNearest)
	var mi monitorInfo
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	if ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi))); ok != 0 {
		return mi.RcWork
	}
	return winRect{Left: 0, Top: 0, Right: 1280, Bottom: 720}
}

func (a *nativeWinApp) openOrUpdatePopup(cmd popupCommand) {
	// 严格限定 4 类单例：vod / live / shorts / music，同类型始终复用唯一窗口
	id := normalizePopupTypeID(cmd.ID)
	relURL, ok := sanitizePopupRelativeURL(cmd.URL)
	if !ok {
		logf("忽略非法独立窗口地址: %q", cmd.URL)
		return
	}
	fullURL := fmt.Sprintf("http://127.0.0.1:%d%s", a.port, relURL)
	title := strings.TrimSpace(cmd.Title)
	if title == "" {
		title = "光影 · LuminaTV 播放器"
	}
	topmost := cmd.Topmost != nil && *cmd.Topmost
	reqW := cmd.Width
	if reqW <= 0 {
		reqW = 1140
	}
	reqH := cmd.Height
	if reqH <= 0 {
		reqH = 680
	}

	popupMu.Lock()
	existing := popupByID[id]
	popupMu.Unlock()

	if existing != nil && existing.hwnd != 0 {
		if tPtr, err := syscall.UTF16PtrFromString(title); err == nil {
			procSetWindowTextW.Call(existing.hwnd, uintptr(unsafe.Pointer(tPtr)))
		}
		if cmd.Topmost != nil {
			existing.topmost = topmost
			z := hwndNoTopmost
			if topmost {
				z = hwndTopmost
			}
			procSetWindowPos.Call(existing.hwnd, z, 0, 0, 0, 0, swpNoMove|swpNoSize)
		}
		if cmd.Width > 0 && cmd.Height > 0 {
			a.applyPopupSize(existing, reqW, reqH, existing.topmost)
		}
		if existing.chromium != nil && existing.lastURL != fullURL {
			existing.lastURL = fullURL
			existing.chromium.Navigate(fullURL)
		}
		procShowWindow.Call(existing.hwnd, swRestore)
		procSetForegroundWindow.Call(existing.hwnd)
		if existing.chromium != nil {
			existing.chromium.Focus()
		}
		return
	}

	registerPopupClass(a)
	work := a.monitorWorkRect()
	anchorBR := topmost || strings.HasPrefix(id, "mini-")
	x, y, winW, winH := computePopupGeometry(int(work.Left), int(work.Top), int(work.Right), int(work.Bottom), reqW, reqH, anchorBR)
	if id == "music" {
		// 独立音乐条默认停靠在屏幕中下部（紧贴任务栏上方居中）
		x = int(work.Left) + (int(work.Right-work.Left)-winW)/2
		y = int(work.Bottom) - winH - 16
		x, y, _, _ = clampRectToWorkArea(x, y, x+winW, y+winH, int(work.Left), int(work.Top), int(work.Right), int(work.Bottom))
	}

	exStyle := uintptr(0)
	if topmost {
		exStyle |= wsExTopmost
	}
	if id == "music" {
		// 独立音乐悬浮条不占用 Windows 任务栏图标
		exStyle |= wsExToolWindow
	}
	clsPtr, _ := syscall.UTF16PtrFromString(popupWindowClassName)
	titlePtr, _ := syscall.UTF16PtrFromString(title)
	winStyle := uintptr(wsPopupFrameless)
	if id == "music" {
		winStyle = uintptr(wsPopupMusic)
	}
	// hwndParent=0 + 无系统标题栏：顶级独立无头窗体，不随主界面最小化/隐藏到托盘而消失
	hwnd, _, _ := procCreateWindowExW.Call(
		exStyle,
		uintptr(unsafe.Pointer(clsPtr)),
		uintptr(unsafe.Pointer(titlePtr)),
		winStyle,
		uintptr(x), uintptr(y), uintptr(winW), uintptr(winH),
		0, 0, 0, 0,
	)
	if hwnd == 0 {
		logf("创建独立播放器窗口失败: id=%s", id)
		return
	}

	if procDwmSetWindowAttribute.Find() == nil {
		dark := uint32(1)
		procDwmSetWindowAttribute.Call(hwnd, 20, uintptr(unsafe.Pointer(&dark)), 4)
		// Win11 原生圆角（DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2）
		round := uint32(2)
		procDwmSetWindowAttribute.Call(hwnd, 33, uintptr(unsafe.Pointer(&round)), 4)
		// Win11 彻底关闭系统默认焦点边框（DWMWA_BORDER_COLOR = 34, DWMWA_COLOR_NONE = 0xFFFFFFFE）
		noBorder := uint32(0xFFFFFFFE)
		procDwmSetWindowAttribute.Call(hwnd, 34, uintptr(unsafe.Pointer(&noBorder)), 4)
	}
	procSetWindowPos.Call(hwnd, 0, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoZOrder|swpNoActivate|swpFrameChanged)

	hostClsPtr, _ := syscall.UTF16PtrFromString(popupHostClassName)
	emptyPtr, _ := syscall.UTF16PtrFromString("")
	webHost, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(hostClsPtr)),
		uintptr(unsafe.Pointer(emptyPtr)),
		wsChild|wsVisible|wsClipChildren,
		0, 0, uintptr(winW), uintptr(winH),
		hwnd, 0, 0, 0,
	)
	if webHost == 0 {
		procDestroyWindow.Call(hwnd)
		logf("创建独立播放器子宿主失败: id=%s", id)
		return
	}

	pw := &nativePopupWin{
		id:          id,
		hwnd:        hwnd,
		webHostHwnd: webHost,
		topmost:     topmost,
		lastURL:     fullURL,
	}
	popupMu.Lock()
	popupByHwnd[hwnd] = pw
	popupByID[id] = pw
	popupMu.Unlock()

	chromium := edge.NewChromium()
	chromium.DataPath = filepath.Join(edgeProfileDir(), "webview2")
	chromium.SetGlobalPermission(edge.CoreWebView2PermissionStateAllow)
	chromium.MessageCallback = func(raw string) {
		a.handleWebMessage(raw, hwnd)
	}
	if !chromium.Embed(webHost) {
		procDestroyWindow.Call(hwnd)
		logf("独立播放器 WebView2 初始化失败: id=%s", id)
		return
	}
	pw.chromium = chromium
	_ = chromium.Show()

	if ctrl := chromium.GetController(); ctrl != nil {
		if ctrl2 := ctrl.GetICoreWebView2Controller2(); ctrl2 != nil {
			if id == "music" {
				_ = ctrl2.PutDefaultBackgroundColor(edge.COREWEBVIEW2_COLOR{A: 255, R: 20, G: 28, B: 41})
			} else {
				_ = ctrl2.PutDefaultBackgroundColor(edge.COREWEBVIEW2_COLOR{A: 255, R: 11, G: 14, B: 20})
			}
		}
	}
	if settings, err := chromium.GetSettings(); err == nil && settings != nil {
		_ = settings.PutIsStatusBarEnabled(false)
		_ = settings.PutAreDefaultContextMenusEnabled(true)
	}

	idJSON, _ := json.Marshal(id)
	chromium.Init(fmt.Sprintf(`(function(){
		window.__luminaDesktop = true;
		window.__luminaPopupId = %s;
		if (!window.__luminaWinFsBound) {
			window.__luminaWinFsBound = true;
			document.addEventListener('fullscreenchange', function () {
				try {
					window.chrome.webview.postMessage(JSON.stringify({
						type: 'fullscreen',
						value: Boolean(document.fullscreenElement)
					}));
				} catch (e) {}
			});
		}
		if (window.__luminaPopupId !== 'music' && !window.__luminaEdgeResizeBound) {
			window.__luminaEdgeResizeBound = true;
			var B = 6;
			var CUR = {
				topleft: 'nwse-resize', bottomright: 'nwse-resize',
				topright: 'nesw-resize', bottomleft: 'nesw-resize',
				left: 'ew-resize', right: 'ew-resize',
				top: 'ns-resize', bottom: 'ns-resize'
			};
			function hitEdge(x, y) {
				if (document.fullscreenElement) return '';
				var w = window.innerWidth, h = window.innerHeight;
				var l = x < B, r = x >= w - B, t = y < B, b = y >= h - B;
				if (t && l) return 'topleft';
				if (t && r) return 'topright';
				if (b && l) return 'bottomleft';
				if (b && r) return 'bottomright';
				if (l) return 'left';
				if (r) return 'right';
				if (t) return 'top';
				if (b) return 'bottom';
				return '';
			}
			window.addEventListener('pointermove', function (e) {
				var edge = hitEdge(e.clientX, e.clientY);
				var next = edge ? CUR[edge] : '';
				if (document.documentElement.style.cursor !== next) {
					document.documentElement.style.cursor = next;
				}
			}, true);
			window.addEventListener('pointerdown', function (e) {
				if (e.button !== 0) return;
				var edge = hitEdge(e.clientX, e.clientY);
				if (!edge) return;
				e.preventDefault();
				e.stopPropagation();
				try {
					window.chrome.webview.postMessage(JSON.stringify({
						type: 'resize_edge',
						id: window.__luminaPopupId,
						edge: edge
					}));
				} catch (err) {}
			}, true);
		}
	})();`, string(idJSON)))

	pw.syncChildBounds()
	chromium.Navigate(fullURL)
	procShowWindow.Call(hwnd, swShow)
	procSetForegroundWindow.Call(hwnd)
	chromium.Focus()
	logf("已弹出无头独立窗口: id=%s topmost=%v %dx%d %s", id, topmost, winW, winH, relURL)
}

func (a *nativeWinApp) applyPopupSize(pw *nativePopupWin, reqW, reqH int, topmost bool) {
	if pw == nil || pw.hwnd == 0 {
		return
	}
	work := workRectForWindow(pw.hwnd)
	winW := clampInt(reqW, 300, int(work.Right-work.Left)-24)
	winH := clampInt(reqH, 48, int(work.Bottom-work.Top)-24)

	var cur winRect
	procGetWindowRect.Call(pw.hwnd, uintptr(unsafe.Pointer(&cur)))
	rawX := int(cur.Left)
	rawY := int(cur.Top)
	if pw.id == "music" {
		// 音乐播放器控制条永远贴底：展开/收起歌词与切换精简模式时锚定底边与水平中心，控制条原地不动
		rawX = (int(cur.Left) + int(cur.Right) - winW) / 2
		rawY = int(cur.Bottom) - winH
	}
	// 严格按工作区边界钳位，不额外回退，避免贴底时向上跳动
	newX, newY, _, _ := clampRectToWorkArea(
		rawX, rawY, rawX+winW, rawY+winH,
		int(work.Left), int(work.Top), int(work.Right), int(work.Bottom),
	)
	z := hwndNoTopmost
	if topmost {
		z = hwndTopmost
	}
	procSetWindowPos.Call(
		pw.hwnd, z,
		uintptr(newX), uintptr(newY), uintptr(winW), uintptr(winH),
		swpNoActivate,
	)
	pw.syncChildBounds()
}

func (a *nativeWinApp) setPopupTopmost(cmd popupCommand) {
	popupMu.Lock()
	pw := popupByID[normalizePopupTypeID(cmd.ID)]
	popupMu.Unlock()
	if pw == nil || pw.hwnd == 0 || cmd.Topmost == nil {
		return
	}
	pw.topmost = *cmd.Topmost
	z := hwndNoTopmost
	if pw.topmost {
		z = hwndTopmost
	}
	procSetWindowPos.Call(pw.hwnd, z, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoActivate)
}

func (a *nativeWinApp) resizePopup(cmd popupCommand) {
	popupMu.Lock()
	pw := popupByID[normalizePopupTypeID(cmd.ID)]
	popupMu.Unlock()
	if pw == nil || pw.hwnd == 0 {
		return
	}
	if cmd.Topmost != nil {
		pw.topmost = *cmd.Topmost
	}
	if cmd.Title != "" {
		if tPtr, err := syscall.UTF16PtrFromString(cmd.Title); err == nil {
			procSetWindowTextW.Call(pw.hwnd, uintptr(unsafe.Pointer(tPtr)))
		}
	}
	a.applyPopupSize(pw, cmd.Width, cmd.Height, pw.topmost)
}

func (a *nativeWinApp) closePopup(id string) {
	popupMu.Lock()
	pw := popupByID[normalizePopupTypeID(id)]
	popupMu.Unlock()
	if pw != nil && pw.hwnd != 0 {
		procDestroyWindow.Call(pw.hwnd)
	}
}

func (a *nativeWinApp) dragPopup(id string) {
	popupMu.Lock()
	pw := popupByID[normalizePopupTypeID(id)]
	popupMu.Unlock()
	if pw != nil && pw.hwnd != 0 {
		var pt winPoint
		procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
		pos := uintptr(uint16(pt.X)) | uintptr(uint16(pt.Y))<<16
		procReleaseCapture.Call()
		procSendMessageW.Call(pw.hwnd, wmNcLButtonDown, htCaption, pos)
	}
}

func (a *nativeWinApp) resizeEdgePopup(id, edge string) {
	popupMu.Lock()
	pw := popupByID[normalizePopupTypeID(id)]
	popupMu.Unlock()
	if pw == nil || pw.hwnd == 0 || pw.fullscreen || pw.id == "music" {
		return
	}
	var ht uintptr
	switch edge {
	case "left":
		ht = htLeft
	case "right":
		ht = htRight
	case "top":
		ht = htTop
	case "bottom":
		ht = htBottom
	case "topleft":
		ht = htTopLeft
	case "topright":
		ht = htTopRight
	case "bottomleft":
		ht = htBottomLeft
	case "bottomright":
		ht = htBottomRight
	default:
		return
	}
	var pt winPoint
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	pos := uintptr(uint16(pt.X)) | uintptr(uint16(pt.Y))<<16
	procReleaseCapture.Call()
	procSendMessageW.Call(pw.hwnd, wmNcLButtonDown, ht, pos)
}

func (a *nativeWinApp) minPopup(id string) {
	popupMu.Lock()
	pw := popupByID[normalizePopupTypeID(id)]
	popupMu.Unlock()
	if pw != nil && pw.hwnd != 0 {
		procShowWindow.Call(pw.hwnd, swMinimize)
	}
}

func (a *nativeWinApp) toggleMaxPopup(id string) {
	popupMu.Lock()
	pw := popupByID[normalizePopupTypeID(id)]
	popupMu.Unlock()
	if pw == nil || pw.hwnd == 0 || pw.id == "music" {
		return
	}
	if isZoomed, _, _ := procIsZoomed.Call(pw.hwnd); isZoomed != 0 {
		procShowWindow.Call(pw.hwnd, swRestore)
	} else {
		procShowWindow.Call(pw.hwnd, swMaximize)
	}
}

func (a *nativeWinApp) closeAllPopups() {
	popupMu.Lock()
	list := make([]*nativePopupWin, 0, len(popupByHwnd))
	for _, pw := range popupByHwnd {
		list = append(list, pw)
	}
	popupMu.Unlock()
	for _, pw := range list {
		if pw.hwnd != 0 {
			procDestroyWindow.Call(pw.hwnd)
		}
	}
}

// handleWebMessage 统一处理主窗口与所有独立播放器窗口发来的 JS 消息。
func (a *nativeWinApp) handleWebMessage(raw string, senderHwnd uintptr) {
	var base struct {
		Type  string `json:"type"`
		Value bool   `json:"value"`
	}
	if err := json.Unmarshal([]byte(raw), &base); err != nil {
		return
	}
	switch base.Type {
	case "fullscreen":
		wp := uintptr(0)
		if base.Value {
			wp = 1
		}
		if senderHwnd == a.hwnd {
			procPostMessageW.Call(a.hwnd, wmAppFullscreen, wp, 0)
		} else {
			procPostMessageW.Call(senderHwnd, wmAppPopupFullscreen, wp, 0)
		}
	case "open_popup", "resize_popup", "set_topmost", "close_popup", "drag_popup", "resize_edge", "min_popup", "toggle_max_popup", "focus_main":
		var cmd popupCommand
		if err := json.Unmarshal([]byte(raw), &cmd); err == nil {
			a.enqueuePopupCmd(cmd)
		}
	}
}
