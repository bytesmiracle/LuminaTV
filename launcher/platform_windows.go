//go:build windows

package main

// Windows 平台实现：命名互斥锁 / Job Object / 注册表代理 / Edge --app / taskkill。
// 逻辑从原 main.go 原样迁移，行为保持不变。

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	kernel32         = syscall.NewLazyDLL("kernel32.dll")
	user32           = syscall.NewLazyDLL("user32.dll")
	advapi32         = syscall.NewLazyDLL("advapi32.dll")
	procCreateMutexW = kernel32.NewProc("CreateMutexW")
	procSetLastError = kernel32.NewProc("SetLastError")
	procGetLastError = kernel32.NewProc("GetLastError")
	procMessageBoxW  = user32.NewProc("MessageBoxW")
	procCreateJobW      = kernel32.NewProc("CreateJobObjectW")
	procSetInfoJob      = kernel32.NewProc("SetInformationJobObject")
	procAssignJob       = kernel32.NewProc("AssignProcessToJobObject")
	procEnumWindows     = user32.NewProc("EnumWindows")
	procIsWindowVisible = user32.NewProc("IsWindowVisible")
	procGetWindowTextW  = user32.NewProc("GetWindowTextW")
	procRegOpenKeyExW   = advapi32.NewProc("RegOpenKeyExW")
	procRegQueryValueExW = advapi32.NewProc("RegQueryValueExW")
	procRegCloseKey     = advapi32.NewProc("RegCloseKey")
)

const (
	jobInfoExtendedLimit = 9
	jobLimitBreakawayOk  = 0x00000800
	jobLimitKillOnClose  = 0x00002000
	procSetQuota         = 0x0100
	procTerminate        = 0x0001
	hkeyCurrentUser      = 0x80000001
	regSZ                = 1
	regDWORD             = 4
	keyQueryValue        = 0x0001
	internetSettings     = `Software\Microsoft\Windows\CurrentVersion\Internet Settings`
)

var jobKeep syscall.Handle

type jobBasicLimit struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}
type ioCounters struct {
	ReadOperationCount  uint64
	WriteOperationCount uint64
	OtherOperationCount uint64
	ReadTransferCount   uint64
	WriteTransferCount  uint64
	OtherTransferCount  uint64
}
type jobExtendedLimit struct {
	BasicLimitInformation jobBasicLimit
	IoInfo                ioCounters
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

// ---------- 单实例锁 ----------
func acquireSingleInstance() bool {
	h := fnv32a(strings.ToLower(baseDir))
	name := fmt.Sprintf("Local\\LuminaTV-Portable-%08x", h)
	np, _ := syscall.UTF16PtrFromString(name)
	// 直接读取 CreateMutexW.Call 返回的 lastError（同一 OS 线程内捕获），避免分步调用 GetLastError 跨线程失效
	hMutex, _, err := procCreateMutexW.Call(0, 1, uintptr(unsafe.Pointer(np)))
	if hMutex == 0 {
		return true
	}
	return err != syscall.Errno(183)
}

func messageBox(text, title string) {
	if title == "" {
		title = "光影 · LuminaTV"
	}
	res := showDarkDialog(darkDialogSpec{
		title:        title,
		heading:      title,
		body:         text,
		primaryLabel: "知道了",
		primaryValue: "ok",
		cancelValue:  "ok",
		allowCancel:  true,
		badgeGlyph:   "i",
	})
	if res.Action == "" {
		t, _ := syscall.UTF16PtrFromString(title)
		b, _ := syscall.UTF16PtrFromString(text)
		procMessageBoxW.Call(0, uintptr(unsafe.Pointer(b)), uintptr(unsafe.Pointer(t)), 0x40|0x40000)
	}
}

// ---------- 防孤儿：任务对象 ----------
func attachJob(pid int, cmd *exec.Cmd) {
	jh, _, _ := procCreateJobW.Call(0, 0)
	if jh == 0 {
		logf("CreateJobObject 失败，跳过任务对象保护")
		return
	}
	jobKeep = syscall.Handle(jh)
	var info jobExtendedLimit
	// 允许显式 detached 的自更新子进程脱离任务对象，同时仍确保主服务随启动器一起退出
	info.BasicLimitInformation.LimitFlags = jobLimitKillOnClose | jobLimitBreakawayOk
	procSetInfoJob.Call(jh, jobInfoExtendedLimit, uintptr(unsafe.Pointer(&info)), uintptr(unsafe.Sizeof(info)))
	hp, err := syscall.OpenProcess(procSetQuota|procTerminate, false, uint32(pid))
	if err != nil {
		logf("OpenProcess(%d) 失败: %v", pid, err)
		return
	}
	defer syscall.CloseHandle(hp)
	if r, _, e := procAssignJob.Call(jh, uintptr(hp)); r == 0 {
		logf("AssignProcessToJob 失败: %v（不影响使用）", e)
		return
	}
	logf("服务已挂任务对象：启动器异常退出时服务会随之终结")
}

func prepareServerCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
}

// ---------- 系统代理（注册表） ----------
func systemProxy() (string, string) {
	h, err := regOpenKey(hkeyCurrentUser, internetSettings)
	if err != nil {
		return "", "读不到系统代理设置"
	}
	defer regCloseKey(h)
	enable, ok := regQueryDword(h, "ProxyEnable")
	if !ok || enable == 0 {
		return "", ""
	}
	server, ok := regQueryString(h, "ProxyServer")
	if !ok || strings.TrimSpace(server) == "" {
		return "", "系统代理开着但没填服务器"
	}
	return parseProxyServer(server)
}

func parseProxyServer(s string) (string, string) {
	for _, part := range strings.Split(s, ";") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		kv := strings.SplitN(part, "=", 2)
		if len(kv) == 2 {
			switch strings.ToLower(strings.TrimSpace(kv[0])) {
			case "http", "https":
				return normalizeProxyURL(strings.TrimSpace(kv[1])), ""
			case "socks":
				return "", "系统代理是 SOCKS，Node 环境变量用不了"
			}
			continue
		}
		return normalizeProxyURL(part), ""
	}
	return "", "代理服务器字段无法解析"
}

func normalizeProxyURL(addr string) string {
	if addr == "" {
		return ""
	}
	if !strings.Contains(addr, "://") {
		addr = "http://" + addr
	}
	return addr
}

func regOpenKey(hive uint32, subKey string) (syscall.Handle, error) {
	var h syscall.Handle
	sk, err := syscall.UTF16PtrFromString(subKey)
	if err != nil {
		return 0, err
	}
	r, _, _ := procRegOpenKeyExW.Call(uintptr(hive), uintptr(unsafe.Pointer(sk)),
		0, keyQueryValue, uintptr(unsafe.Pointer(&h)))
	if r != 0 {
		return 0, fmt.Errorf("RegOpenKeyExW 返回 %d", r)
	}
	return h, nil
}
func regCloseKey(h syscall.Handle) {
	if h != 0 {
		procRegCloseKey.Call(uintptr(h))
	}
}
func regQueryString(h syscall.Handle, name string) (string, bool) {
	n, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return "", false
	}
	var typ, size uint32
	r, _, _ := procRegQueryValueExW.Call(uintptr(h), uintptr(unsafe.Pointer(n)), 0,
		uintptr(unsafe.Pointer(&typ)), 0, uintptr(unsafe.Pointer(&size)))
	if r != 0 || typ != regSZ || size < 2 {
		return "", false
	}
	buf := make([]uint16, size/2)
	r, _, _ = procRegQueryValueExW.Call(uintptr(h), uintptr(unsafe.Pointer(n)), 0,
		uintptr(unsafe.Pointer(&typ)), uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if r != 0 {
		return "", false
	}
	return strings.TrimRight(syscall.UTF16ToString(buf), "\x00"), true
}
func regQueryDword(h syscall.Handle, name string) (uint32, bool) {
	n, err := syscall.UTF16PtrFromString(name)
	if err != nil {
		return 0, false
	}
	var typ, size, val uint32
	size = 4
	r, _, _ := procRegQueryValueExW.Call(uintptr(h), uintptr(unsafe.Pointer(n)), 0,
		uintptr(unsafe.Pointer(&typ)), uintptr(unsafe.Pointer(&val)), uintptr(unsafe.Pointer(&size)))
	if r != 0 || typ != regDWORD {
		return 0, false
	}
	return val, true
}

// ---------- 开窗 ----------
func findEdge() string {
	cands := []string{
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "Microsoft", "Edge", "Application", "msedge.exe"),
	}
	for _, c := range cands {
		if c != "" {
			if _, err := os.Stat(c); err == nil {
				return c
			}
		}
	}
	return ""
}

func isDirWritable(dir string) bool {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return false
	}
	probe := filepath.Join(dir, ".write-probe")
	f, err := os.Create(probe)
	if err != nil {
		return false
	}
	_ = f.Close()
	_ = os.Remove(probe)
	return true
}

func edgeProfileDir() string {
	// 优先把 WebView2 与缓存数据存放在程序安装目录下的 data 子目录（如 e:\LuminaTV\data），
	// 避免把视频预缓存写入 C 盘；仅当安装目录不可写（例如 Program Files）时才回退 %LOCALAPPDATA%。
	if baseDir != "" {
		portable := filepath.Join(baseDir, "data")
		if isDirWritable(portable) {
			return portable
		}
	}
	if v := os.Getenv("LOCALAPPDATA"); v != "" {
		return filepath.Join(v, "LuminaTV-Portable")
	}
	return filepath.Join(os.TempDir(), "LuminaTV-Portable")
}

func openWindow(url string) (*exec.Cmd, bool) {
	profile := edgeProfileDir()
	ws := loadWindowState()
	logf("Edge 配置目录: %s，恢复窗口: %dx%d @ (%d,%d)", profile, ws.Width, ws.Height, ws.X, ws.Y)
	if edge := findEdge(); edge != "" {
		c := exec.Command(
			edge,
			"--app="+url,
			"--user-data-dir="+profile,
			fmt.Sprintf("--window-size=%d,%d", ws.Width, ws.Height),
			fmt.Sprintf("--window-position=%d,%d", ws.X, ws.Y),
		)
		c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		if err := c.Start(); err == nil {
			return c, true
		} else {
			logf("启动 Edge 失败: %v，回退默认浏览器", err)
		}
	} else {
		logf("未找到 Edge，回退默认浏览器")
	}
	c := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = c.Start()
	return nil, false
}

func luminaTVWindowAlive() bool {
	// 用 EnumWindows + 子串匹配应用标题（与 macOS 对齐），避免进入 /watch、/live 标题变更后误判关窗杀服务
	found := false
	cb := syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return 1
		}
		var buf [256]uint16
		n, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		if n > 0 && matchesAppTitle(syscall.UTF16ToString(buf[:n])) {
			found = true
			return 0
		}
		return 1
	})
	procEnumWindows.Call(cb, 0)
	return found
}

func waitWindowClose(appCmd *exec.Cmd, launchedAt time.Time) bool {
	// 后台周期性采样窗口位置与大小，关闭后持久化以便下次精准恢复
	stopTrack := make(chan struct{})
	var lastWS windowState
	var hasWS bool
	go func() {
		ticker := time.NewTicker(1500 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-stopTrack:
				return
			case <-ticker.C:
				if ws, ok := captureWindowRect(); ok {
					lastWS = ws
					hasWS = true
				}
			}
		}
	}()
	defer func() {
		close(stopTrack)
		if hasWS {
			saveWindowState(lastWS)
			logf("已保存窗口状态: %dx%d @ (%d,%d)", lastWS.Width, lastWS.Height, lastWS.X, lastWS.Y)
		}
	}()

	_ = appCmd.Wait()
	retryUntil := time.Now()
	if time.Since(launchedAt) < 5*time.Second {
		retryUntil = time.Now().Add(15 * time.Second)
	}
	for {
		if ws, ok := captureWindowRect(); ok {
			lastWS = ws
			hasWS = true
		}
		if !luminaTVWindowAlive() {
			if time.Now().Before(retryUntil) {
				time.Sleep(time.Second)
				continue
			}
			logf("Edge 进程已退出且无应用窗口")
			return true
		}
		time.Sleep(windowPollEvery)
	}
}

// ---------- 进程清理 ----------
func stopServer(cmd *exec.Cmd, procDone <-chan error) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	pid := cmd.Process.Pid
	tk := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(pid))
	tk.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if out, err := tk.CombinedOutput(); err != nil {
		logf("taskkill 未成功（%v），改为直接终结主进程: %s", err, strings.TrimSpace(string(out)))
	} else {
		logf("taskkill 已清理进程树 PID=%d", pid)
	}
	if err := cmd.Process.Kill(); err != nil {
		logf("终结主进程 PID=%d: %v", pid, err)
	}
	// 等待唯一的 cmd.Wait() goroutine 回收，避免双 Wait 数据竞态
	select {
	case <-procDone:
	case <-time.After(5 * time.Second):
	}
	logf("服务已停止 PID=%d", pid)
}

// ---------- 杂项 ----------
func nodeRuntimePath(baseDir string) string {
	return filepath.Join(baseDir, "runtime", "node.exe")
}

func resolveBaseDir(exe string) string {
	return filepath.Dir(exe)
}
