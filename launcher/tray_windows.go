//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"
)

var (
	shell32                 = syscall.NewLazyDLL("shell32.dll")
	procShellNotifyIconW    = shell32.NewProc("Shell_NotifyIconW")
	procShellExecuteW       = shell32.NewProc("ShellExecuteW")
	procGetSystemMetrics    = user32.NewProc("GetSystemMetrics")
	procGetWindowRect       = user32.NewProc("GetWindowRect")
	procRegisterClassExW    = user32.NewProc("RegisterClassExW")
	procCreateWindowExW     = user32.NewProc("CreateWindowExW")
	procDestroyWindow       = user32.NewProc("DestroyWindow")
	procDefWindowProcW      = user32.NewProc("DefWindowProcW")
	procGetMessageW         = user32.NewProc("GetMessageW")
	procTranslateMessage    = user32.NewProc("TranslateMessage")
	procDispatchMessageW    = user32.NewProc("DispatchMessageW")
	procPostQuitMessage     = user32.NewProc("PostQuitMessage")
	procPostMessageW        = user32.NewProc("PostMessageW")
	procLoadIconW           = user32.NewProc("LoadIconW")
	procLoadImageW          = user32.NewProc("LoadImageW")
	procCreatePopupMenu     = user32.NewProc("CreatePopupMenu")
	procAppendMenuW         = user32.NewProc("AppendMenuW")
	procTrackPopupMenu      = user32.NewProc("TrackPopupMenu")
	procDestroyMenu         = user32.NewProc("DestroyMenu")
	procGetCursorPos        = user32.NewProc("GetCursorPos")
	procSetForegroundWindow = user32.NewProc("SetForegroundWindow")
)

const (
	smCxScreen       = 0
	smCyScreen       = 1
	mbYesNo          = 0x04
	mbYesNoCancel    = 0x03
	mbIconQuestion   = 0x20
	mbTopMost        = 0x40000
	idYes            = 6
	idNo             = 7
	idCancel         = 2
	wmUser           = 0x0400
	wmTrayCallback   = wmUser + 1
	wmCommand        = 0x0111
	wmDestroy        = 0x0002
	wmLButtonUp      = 0x0202
	wmLButtonDblClk  = 0x0203
	wmRButtonUp      = 0x0205
	nimAdd           = 0x00000000
	nimDelete        = 0x00000002
	nifMessage       = 0x00000001
	nifIcon          = 0x00000002
	nifTip           = 0x00000004
	mfString         = 0x00000000
	mfSeparator      = 0x00000800
	tpmBottomAlign   = 0x0020
	tpmLeftAlign     = 0x0000
	idiApplication   = 32512
	cmdTrayOpen      = 1001
	cmdTrayLAN       = 1002
	cmdTrayUpdate    = 1003
	cmdTrayResetAsk  = 1004
	cmdTrayExit      = 1005
	cmdTrayFirewall  = 1006
)

type winRect struct {
	Left, Top, Right, Bottom int32
}

type winPoint struct {
	X, Y int32
}

type wndClassEx struct {
	CbSize        uint32
	Style         uint32
	LpfnWndProc   uintptr
	CbClsExtra    int32
	CbWndExtra    int32
	HInstance     uintptr
	HIcon         uintptr
	HCursor       uintptr
	HbrBackground uintptr
	LpszMenuName  *uint16
	LpszClassName *uint16
	HIconSm       uintptr
}

type winMsg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      winPoint
}

type notifyIconData struct {
	CbSize           uint32
	Hwnd             uintptr
	UID              uint32
	UFlags           uint32
	UCallbackMessage uint32
	HIcon            uintptr
	SzTip            [128]uint16
}

func getScreenSize() (int, int) {
	w, _, _ := procGetSystemMetrics.Call(smCxScreen)
	h, _, _ := procGetSystemMetrics.Call(smCyScreen)
	return int(w), int(h)
}

func confirmYesNo(text, title string) bool {
	t, _ := syscall.UTF16PtrFromString(title)
	b, _ := syscall.UTF16PtrFromString(text)
	r, _, _ := procMessageBoxW.Call(0, uintptr(unsafe.Pointer(b)), uintptr(unsafe.Pointer(t)), mbYesNo|mbIconQuestion|mbTopMost)
	return r == idYes
}

// askCloseAction 返回 "tray" 或 "exit"，并在用户选择记住时写回 ini
func askCloseAction(iniPath string) string {
	text := "关闭窗口后希望如何处理？\n\n" +
		"• [是] 最小化到系统托盘（后台继续运行，局域网设备随时可看）\n" +
		"• [否] 直接退出并停止服务\n" +
		"• [取消] 最小化到托盘，并记住为默认选项"
	t, _ := syscall.UTF16PtrFromString("光影TV (LuminaTV)")
	b, _ := syscall.UTF16PtrFromString(text)
	r, _, _ := procMessageBoxW.Call(0, uintptr(unsafe.Pointer(b)), uintptr(unsafe.Pointer(t)), mbYesNoCancel|mbIconQuestion|mbTopMost)
	switch r {
	case idNo:
		return "exit"
	case idCancel:
		persistCloseAction(iniPath, "tray")
		return "tray"
	default:
		return "tray"
	}
}

func openExternalURL(u string) {
	c := exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = c.Start()
}

// captureWindowRect 查找当前可见的 LuminaTV 应用窗口并读取其位置和大小
func captureWindowRect() (windowState, bool) {
	var found bool
	var ws windowState
	cb := syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return 1
		}
		var buf [256]uint16
		n, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		if n > 0 && matchesAppTitle(syscall.UTF16ToString(buf[:n])) {
			var rc winRect
			if ok, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&rc))); ok != 0 {
				w := int(rc.Right - rc.Left)
				h := int(rc.Bottom - rc.Top)
				if w >= 640 && h >= 480 {
					ws = windowState{X: int(rc.Left), Y: int(rc.Top), Width: w, Height: h}
					found = true
					return 0
				}
			}
		}
		return 1
	})
	procEnumWindows.Call(cb, 0)
	return ws, found
}

type trayActions struct {
	onOpen     func()
	onLAN      func()
	onFirewall func()
	onUpdate   func()
	onReset    func()
	onExit     func()
}

// allowWindowsFirewallPort 通过系统 UAC 提权一键放行指定 TCP 端口的入站局域网连接
func allowWindowsFirewallPort(port int) {
	verb, _ := syscall.UTF16PtrFromString("runas")
	file, _ := syscall.UTF16PtrFromString("cmd.exe")
	cmdArg := fmt.Sprintf(
		`/c netsh advfirewall firewall delete rule name="LuminaTV" >nul 2>&1 & netsh advfirewall firewall add rule name="LuminaTV" dir=in action=allow protocol=TCP localport=%d profile=private,domain,public`,
		port,
	)
	params, _ := syscall.UTF16PtrFromString(cmdArg)
	r, _, _ := procShellExecuteW.Call(
		0,
		uintptr(unsafe.Pointer(verb)),
		uintptr(unsafe.Pointer(file)),
		uintptr(unsafe.Pointer(params)),
		0,
		0, // SW_HIDE
	)
	if r <= 32 {
		messageBox(
			fmt.Sprintf("未能自动放行防火墙（可能取消了管理员授权）。\n\n如需手动放行，请以管理员身份运行：\nnetsh advfirewall firewall add rule name=\"LuminaTV\" dir=in action=allow protocol=TCP localport=%d", port),
			"光影TV 防火墙提示",
		)
		return
	}
	logf("已请求 UAC 放行 Windows 防火墙 TCP 端口 %d", port)
	messageBox(
		fmt.Sprintf("已触发 Windows 防火墙放行 TCP %d 端口（含专用/公用网络）。\n同局域网手机、平板、电视现在可直接访问。", port),
		"光影TV 防火墙",
	)
}

var activeTrayActions trayActions

func showTrayMenu(hwnd uintptr) {
	hMenu, _, _ := procCreatePopupMenu.Call()
	if hMenu == 0 {
		return
	}
	defer procDestroyMenu.Call(hMenu)

	addItem := func(id uintptr, label string) {
		p, _ := syscall.UTF16PtrFromString(label)
		procAppendMenuW.Call(hMenu, mfString, id, uintptr(unsafe.Pointer(p)))
	}
	addItem(cmdTrayOpen, "打开 光影TV")
	addItem(cmdTrayLAN, "查看局域网访问地址")
	addItem(cmdTrayFirewall, "放行 Windows 防火墙端口")
	addItem(cmdTrayUpdate, "检查 GitHub 新版本")
	addItem(cmdTrayResetAsk, "重置关窗询问提示")
	procAppendMenuW.Call(hMenu, mfSeparator, 0, 0)
	addItem(cmdTrayExit, "退出 光影TV")

	var pt winPoint
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	procSetForegroundWindow.Call(hwnd)
	procTrackPopupMenu.Call(hMenu, tpmBottomAlign|tpmLeftAlign, uintptr(pt.X), uintptr(pt.Y), 0, hwnd, 0)
}

func trayWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	switch msg {
	case wmTrayCallback:
		switch lParam {
		case wmLButtonUp, wmLButtonDblClk:
			if activeTrayActions.onOpen != nil {
				go activeTrayActions.onOpen()
			}
		case wmRButtonUp:
			showTrayMenu(hwnd)
		}
		return 0
	case wmCommand:
		switch wParam & 0xffff {
		case cmdTrayOpen:
			if activeTrayActions.onOpen != nil {
				go activeTrayActions.onOpen()
			}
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
			procDestroyWindow.Call(hwnd)
		}
		return 0
	case wmDestroy:
		procPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return r
}

// runTrayLoop 在系统托盘常驻直到用户选择「退出」或服务进程异常退出
func runTrayLoop(port int, lan bool, url, iniPath, updateRepo, currentVer, proxy string, procDone <-chan error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	className, _ := syscall.UTF16PtrFromString("LuminaTVTrayWindowClass")
	hIcon := loadBrandTrayIcon()
	wc := wndClassEx{
		CbSize:        uint32(unsafe.Sizeof(wndClassEx{})),
		LpfnWndProc:   syscall.NewCallback(trayWndProc),
		LpszClassName: className,
		HIcon:         hIcon,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	hwnd, _, _ := procCreateWindowExW.Call(
		0,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(className)),
		0, 0, 0, 0, 0, 0, 0, 0, 0,
	)
	if hwnd == 0 {
		logf("创建托盘隐藏窗口失败，等待服务退出")
		<-procDone
		return
	}

	var nid notifyIconData
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.Hwnd = hwnd
	nid.UID = 1
	nid.UFlags = nifMessage | nifIcon | nifTip
	nid.UCallbackMessage = wmTrayCallback
	nid.HIcon = hIcon
	tip := fmt.Sprintf("光影TV (LuminaTV) - 端口 %d", port)
	if u16, err := syscall.UTF16FromString(tip); err == nil {
		copy(nid.SzTip[:], u16)
	}
	procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid)))
	defer procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&nid)))

	activeTrayActions = trayActions{
		onOpen: func() {
			if exe, err := os.Executable(); err == nil {
				c := exec.Command(exe)
				c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
				if c.Start() == nil {
					return
				}
			}
			_, _ = openWindow(url)
		},
		onLAN: func() {
			if lan {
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
			checkGitHubUpdate(updateRepo, currentVer, proxy, true)
		},
		onReset: func() {
			persistCloseAction(iniPath, "ask")
			messageBox("已重置为关闭窗口时每次询问。", "光影TV")
		},
	}

	// 若后端 Node 服务异常退出，自动退出托盘消息循环
	go func() {
		<-procDone
		procPostMessageW.Call(hwnd, wmDestroy, 0, 0)
	}()

	logf("已最小化到 Windows 系统托盘（右键托盘图标可打开窗口、查看局域网地址、检查更新或退出）")

	var m winMsg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func loadBrandTrayIcon() uintptr {
	const (
		imageIcon      = 1
		lrLoadFromFile = 0x0010
		lrDefaultSize  = 0x0040
	)
	if exePath, err := os.Executable(); err == nil {
		icoPath := filepath.Join(filepath.Dir(exePath), "LuminaTV.ico")
		if u16, err := syscall.UTF16PtrFromString(icoPath); err == nil {
			h, _, _ := procLoadImageW.Call(0, uintptr(unsafe.Pointer(u16)), imageIcon, 0, 0, lrLoadFromFile|lrDefaultSize)
			if h != 0 {
				return h
			}
		}
	}
	h, _, _ := procLoadIconW.Call(0, idiApplication)
	return h
}
