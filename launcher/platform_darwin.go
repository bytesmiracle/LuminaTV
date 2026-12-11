//go:build darwin

package main

// macOS 平台实现：文件锁单实例 / scutil 系统代理 / Chrome --app / AppleScript 守窗 / 进程组清理。

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"
)

var lockFile *os.File

// ---------- 单实例锁：flock ----------
func acquireSingleInstance() bool {
	h := fnv32a(strings.ToLower(baseDir))
	path := filepath.Join(os.TempDir(), fmt.Sprintf("luminatv-portable-%08x.lock", h))
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return true // 拿不到锁文件就放行，总比起不来强
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return false
	}
	lockFile = f
	return true
}

func messageBox(text, title string) {
	// SSH/无 GUI session 时 osascript 会失败，静默降级到日志
	script := fmt.Sprintf(`display dialog "%s" with title "%s" buttons {"OK"} default button 1`,
		escapeAppleScript(text), escapeAppleScript(title))
	c := exec.Command("osascript", "-e", script)
	if out, err := c.CombinedOutput(); err != nil {
		logf("messageBox 不可用（%v）: %s", err, strings.TrimSpace(string(out)))
	}
}

func escapeAppleScript(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	s = strings.ReplaceAll(s, "\n", " ")
	return s
}

// ---------- 防孤儿：进程组 ----------
func attachJob(pid int, cmd *exec.Cmd) {
	// Setpgid 已在 prepareServerCmd 中于 fork/exec 前生效
	if cmd.Process != nil {
		logf("服务已放入独立进程组 PID=%d", pid)
	}
}

func prepareServerCmd(cmd *exec.Cmd) {
	// 必须在 cmd.Start() 前设置 Setpgid，否则 execve 后调用 Setpgid 会失败留下孤儿进程树
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// ---------- 系统代理：scutil --proxy ----------
func systemProxy() (string, string) {
	out, err := exec.Command("scutil", "--proxy").CombinedOutput()
	if err != nil {
		return "", "scutil --proxy 读取失败"
	}
	text := string(out)
	var host, port string
	if regexCapture(text, `(?m)^\s*HTTPEnable\s*:\s*(\d+)`) == "1" {
		host = regexCapture(text, `(?m)^\s*HTTPProxy\s*:\s*(.+)$`)
		port = regexCapture(text, `(?m)^\s*HTTPPort\s*:\s*(\d+)`)
	} else if regexCapture(text, `(?m)^\s*HTTPSEnable\s*:\s*(\d+)`) == "1" {
		host = regexCapture(text, `(?m)^\s*HTTPSProxy\s*:\s*(.+)$`)
		port = regexCapture(text, `(?m)^\s*HTTPSPort\s*:\s*(\d+)`)
	} else {
		return "", ""
	}
	host = strings.TrimSpace(host)
	port = strings.TrimSpace(port)
	if host == "" {
		return "", "系统代理开着但没有代理主机地址"
	}
	addr := host
	if port != "" {
		addr = host + ":" + port
	}
	if !strings.Contains(addr, "://") {
		addr = "http://" + addr
	}
	return addr, ""
}

// 正则提取第一个捕获组
func regexCapture(text, pattern string) string {
	re, err := regexp.Compile(pattern)
	if err != nil {
		return ""
	}
	m := re.FindStringSubmatch(text)
	if len(m) < 2 {
		return ""
	}
	return strings.TrimSpace(m[1])
}

// ---------- 开窗：Chrome/Edge --app ----------
func findBrowser() string {
	cands := []string{
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		filepath.Join(os.Getenv("HOME"), "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
		filepath.Join(os.Getenv("HOME"), "Applications", "Microsoft Edge.app", "Contents", "MacOS", "Microsoft Edge"),
	}
	for _, c := range cands {
		if _, err := os.Stat(c); err == nil {
			return c
		}
	}
	return ""
}

func browserProfileDir() string {
	home := os.Getenv("HOME")
	if home == "" {
		home = os.TempDir()
	}
	return filepath.Join(home, "Library", "Application Support", "LuminaTV-Portable")
}

func openWindow(url string) (*exec.Cmd, bool) {
	profile := browserProfileDir()
	ws := loadWindowState()
	logf("浏览器配置目录: %s，恢复窗口: %dx%d @ (%d,%d)", profile, ws.Width, ws.Height, ws.X, ws.Y)
	if browser := findBrowser(); browser != "" {
		c := exec.Command(
			browser,
			"--app="+url,
			"--user-data-dir="+profile,
			fmt.Sprintf("--window-size=%d,%d", ws.Width, ws.Height),
			fmt.Sprintf("--window-position=%d,%d", ws.X, ws.Y),
		)
		if err := c.Start(); err == nil {
			return c, true
		} else {
			logf("启动浏览器失败: %v，回退默认浏览器", err)
		}
	}
	// 回退默认浏览器（open 会秒退，无法守窗）
	c := exec.Command("open", url)
	_ = c.Start()
	return nil, false
}

func luminaTVWindowAlive() bool {
	// 仅在浏览器已运行时查询窗口标题，避免 AppleScript 自动拉起未运行的 Chrome/Edge
	scripts := []string{
		`if application "Google Chrome" is running then tell application "Google Chrome" to get title of every window`,
		`if application "Microsoft Edge" is running then tell application "Microsoft Edge" to get title of every window`,
	}
	for _, script := range scripts {
		out, err := exec.Command("osascript", "-e", script).Output()
		if err == nil && matchesAppTitle(string(out)) {
			return true
		}
	}
	return false
}

func waitWindowClose(appCmd *exec.Cmd, launchedAt time.Time) bool {
	// macOS 上 --app 浏览器主进程可能 forks，Wait() 语义不如 Windows 稳定；
	// 采用「进程退出 + 窗口消失」双确认，同时记录窗口位置与尺寸
	var lastWS windowState
	var hasWS bool
	defer func() {
		if hasWS {
			saveWindowState(lastWS)
		}
	}()

	done := make(chan error, 1)
	go func() { done <- appCmd.Wait() }()
	procExited := false
	retryUntil := time.Now()
	if time.Since(launchedAt) < 5*time.Second {
		retryUntil = time.Now().Add(15 * time.Second)
	}
	for {
		if ws, ok := captureWindowRect(); ok {
			lastWS = ws
			hasWS = true
		}
		select {
		case <-done:
			procExited = true
		default:
		}
		if procExited {
			if !luminaTVWindowAlive() {
				if time.Now().Before(retryUntil) {
					time.Sleep(time.Second)
					continue
				}
				logf("浏览器进程已退出且无应用窗口")
				return true
			}
		}
		time.Sleep(windowPollEvery)
	}
}

// ---------- 进程清理：kill 进程组 ----------
func stopServer(cmd *exec.Cmd, procDone <-chan error) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	pid := cmd.Process.Pid
	// 先向整个进程组发 SIGTERM（负 PID）
	if err := syscall.Kill(-pid, syscall.SIGTERM); err != nil {
		logf("进程组 SIGTERM 失败（%v），单独终止主进程", err)
		_ = cmd.Process.Kill()
	} else {
		logf("已向进程组 PID=%d 发 SIGTERM", pid)
	}
	// 等待唯一的 cmd.Wait() goroutine 回收；5s 超时未退则升级 SIGKILL，防止长连接卡死退出
	select {
	case <-procDone:
	case <-time.After(5 * time.Second):
		logf("进程组 PID=%d 超时未退出，升级 SIGKILL", pid)
		_ = syscall.Kill(-pid, syscall.SIGKILL)
		_ = cmd.Process.Kill()
		select {
		case <-procDone:
		case <-time.After(2 * time.Second):
		}
	}
	logf("服务已停止 PID=%d", pid)
}

// ---------- 杂项 ----------
func nodeRuntimePath(baseDir string) string {
	return filepath.Join(baseDir, "runtime", "node-mac-"+runtime.GOARCH)
}

// .app bundle 里 exe 在 Contents/MacOS/，资源(app/、runtime/)放在 .app 同级目录，
// 所以从 exe 所在目录上溯三级：MacOS → Contents → LuminaTV.app → 父目录
func resolveBaseDir(exe string) string {
	d := filepath.Dir(exe)
	if strings.HasSuffix(d, filepath.Join("Contents", "MacOS")) &&
		strings.HasSuffix(filepath.Dir(filepath.Dir(d)), ".app") {
		return filepath.Dir(filepath.Dir(filepath.Dir(d)))
	}
	return d
}

func focusRunningNativeWindow() bool {
	return false
}

func runNativeDesktopApp(_ appConfig, _ int, _, _, _, _ string, _ <-chan error) bool {
	return false
}
