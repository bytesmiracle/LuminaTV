package main

// 光影 · LuminaTV 便携版启动器（跨平台）
// 双击 LuminaTV.exe (Windows) / LuminaTV.app (macOS) 即可：
//  1. 若已有 LuminaTV 在 2026-2045 运行 → 直接开窗，不起第二个服务
//  2. 否则选空闲端口起内置 node 服务（等就绪）→ 应用模式开窗
//  3. 用户关窗 → 询问最小化到托盘或直接退出
// 平台相关实现（单实例锁/系统代理/开窗/进程清理）在 platform_windows.go 与 platform_darwin.go。

import (
	"bufio"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	readyTimeout    = 90 * time.Second
	pollInterval    = 400 * time.Millisecond
	windowPollEvery = 2 * time.Second
	scanPortFrom    = 2026
	scanPortTo      = 2045
	logMaxBytes     = 5 * 1024 * 1024
)

var (
	baseDir string
	logFile *os.File
)

func logf(format string, args ...interface{}) {
	if logFile == nil {
		return
	}
	fmt.Fprintf(logFile, "[%s] %s\n", time.Now().Format("01-02 15:04:05"), fmt.Sprintf(format, args...))
}

// ========================= 配置 =========================

type appConfig struct {
	Proxy       string
	LAN         bool
	Port        int
	CloseAction string
	UpdateRepo  string
}

func loadIni(path string) appConfig {
	// 默认开启局域网访问（lan=true），方便本人及同局域网手机/平板/电视浏览器访问；
	// 如需仅限本机访问，可在 ini 中设置 lan=false。
	cfg := appConfig{
		Proxy:       "auto",
		LAN:         true,
		CloseAction: "ask",
		UpdateRepo:  "bytesmiracle/LuminaTV",
	}
	f, err := os.Open(path)
	if err != nil {
		return cfg
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if i := strings.IndexByte(line, '='); i > 0 {
			k := strings.TrimSpace(line[:i])
			v := strings.TrimSpace(line[i+1:])
			if strings.EqualFold(k, "proxy") {
				cfg.Proxy = v
			} else if strings.EqualFold(k, "lan") {
				cfg.LAN = strings.EqualFold(v, "true") || v == "1"
			} else if strings.EqualFold(k, "port") {
				if p, err := strconv.Atoi(v); err == nil && p >= 1024 && p <= 65535 {
					cfg.Port = p
				}
			} else if strings.EqualFold(k, "close_action") {
				lv := strings.ToLower(v)
				if lv == "ask" || lv == "tray" || lv == "exit" {
					cfg.CloseAction = lv
				}
			} else if strings.EqualFold(k, "update_repo") {
				cfg.UpdateRepo = v
			}
		}
	}
	return cfg
}

// auto   = 跟随系统代理（Windows 注册表 / macOS scutil），没开则直连
// direct = 强制直连
// 其他值 = 当代理地址用，如 http://127.0.0.1:7890
func resolveProxy(cfg appConfig) string {
	p := strings.TrimSpace(cfg.Proxy)
	switch {
	case strings.EqualFold(p, "auto"):
		px, note := systemProxy()
		if px == "" {
			if note != "" {
				logf("系统代理不可用（%s），出站直连", note)
			} else {
				logf("系统代理未开启，出站直连")
			}
			return ""
		}
		logf("系统代理已开启，出站走 %s", px)
		return px
	case strings.EqualFold(p, "direct"):
		return ""
	default:
		return p
	}
}

// ========================= 网络探测 =========================

func directClient() *http.Client {
	return newDirectClient()
}

func probeLuminaTV(c *http.Client, port int) bool {
	resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/api/status", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	buf := make([]byte, 1024)
	n, _ := resp.Body.Read(buf)
	return strings.Contains(string(buf[:n]), "passwordRequired")
}

func findRunningLuminaTV(c *http.Client, preferredPort int) int {
	from, to := scanPortFrom, scanPortTo
	if preferredPort >= 1024 && preferredPort <= 65535 {
		from = preferredPort
		to = preferredPort + 19
		if to > 65535 {
			to = 65535
		}
	}
	for p := from; p <= to; p++ {
		if probeLuminaTV(c, p) {
			return p
		}
	}
	return 0
}

func pickPort(preferred int) int {
	if preferred >= 1024 && preferred <= 65535 {
		if ln, err := listenTCP("127.0.0.1:" + strconv.Itoa(preferred)); err == nil {
			ln.Close()
			return preferred
		}
	}
	for p := scanPortFrom; p <= scanPortTo; p++ {
		ln, err := listenTCP("127.0.0.1:" + strconv.Itoa(p))
		if err == nil {
			ln.Close()
			return p
		}
	}
	ln, err := listenTCP("127.0.0.1:0")
	if err != nil {
		return scanPortFrom
	}
	defer ln.Close()
	return tcpPort(ln)
}

// ========================= 子进程环境 =========================

func loadDotEnv(envPath string) map[string]string {
	res := make(map[string]string)
	b, err := os.ReadFile(envPath)
	if err != nil {
		return res
	}
	for _, raw := range strings.Split(string(b), "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "export ") {
			line = strings.TrimSpace(strings.TrimPrefix(line, "export "))
		}
		i := strings.IndexByte(line, '=')
		if i <= 0 {
			continue
		}
		k := strings.TrimSpace(line[:i])
		v := strings.TrimSpace(line[i+1:])
		if len(v) >= 2 && ((v[0] == '"' && v[len(v)-1] == '"') || (v[0] == '\'' && v[len(v)-1] == '\'')) {
			v = v[1 : len(v)-1]
		}
		if k != "" {
			res[k] = v
		}
	}
	return res
}

func buildEnv(proxy string, port int, appDir string) []string {
	drop := map[string]bool{
		"HTTP_PROXY": true, "HTTPS_PROXY": true, "http_proxy": true, "https_proxy": true,
		"NO_PROXY": true, "no_proxy": true, "NODE_USE_ENV_PROXY": true,
	}
	// Next.js standalone (node server.js) 不会自动读取 app/.env，
	// 必须由启动器显式加载并注入子进程环境，确保 PASSWORD / DEFAULT_SOURCES / DEFAULT_LIVE_SOURCES / DEFAULT_SUBSCRIPTIONS 全部生效。
	dotEnv := loadDotEnv(filepath.Join(appDir, ".env"))
	out := make([]string, 0, len(os.Environ())+len(dotEnv)+8)
	for _, e := range os.Environ() {
		k := e
		if i := strings.IndexByte(e, '='); i > 0 {
			k = e[:i]
		}
		if drop[k] {
			continue
		}
		// 若 app/.env 显式定义了该变量，以 app/.env 为准（避免宿主机旧环境变量覆盖便携包配置）
		if _, exists := dotEnv[k]; exists {
			continue
		}
		out = append(out, e)
	}
	for k, v := range dotEnv {
		if drop[k] {
			continue
		}
		out = append(out, k+"="+v)
	}
	out = append(out, "LUMINA_ENV_FILE="+filepath.Join(appDir, ".env"))
	out = append(out, "NODE_USE_ENV_PROXY=1")
	if proxy != "" {
		out = append(out, "HTTP_PROXY="+proxy, "HTTPS_PROXY="+proxy, "NO_PROXY=localhost,127.0.0.1")
	} else {
		out = append(out, "NO_PROXY=*")
	}
	return out
}

// ========================= 主流程 =========================

func main() {
	defer func() {
		if r := recover(); r != nil {
			logf("panic: %v", r)
			messageBox(fmt.Sprintf("启动器内部错误：%v", r), "光影 · LuminaTV")
		}
	}()

	exe, err := os.Executable()
	if err != nil {
		exe = os.Args[0]
	}
	baseDir = resolveBaseDir(exe)

	logPath := filepath.Join(baseDir, "launcher.log")
	if st, err := os.Stat(logPath); err == nil && st.Size() > logMaxBytes {
		os.Truncate(logPath, 0)
	}
	if lf, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644); err == nil {
		logFile = lf
		defer lf.Close()
	}
	headless := false
	for _, arg := range os.Args[1:] {
		if arg == "--headless" || arg == "--daemon" || arg == "--background" {
			headless = true
		}
	}

	logf("=== 光影TV (LuminaTV) 便携版启动 (headless=%v) ===", headless)
	logf("目录: %s", baseDir)

	iniPath := filepath.Join(baseDir, "LuminaTV.ini")
	if _, err := os.Stat(iniPath); err != nil {
		iniPath = filepath.Join(baseDir, "LibreTV.ini")
	}
	cfg := loadIni(iniPath)
	proxy := resolveProxy(cfg)
	if proxy != "" {
		logf("出站代理: %s", proxy)
	} else {
		logf("出站代理: 无（直连）")
	}

	probe := directClient()

	// 1) 已有服务在跑？headless 模式直接退出，普通模式优先唤醒已打开的原生窗口，否则开窗，不起第二个服务
	if p := findRunningLuminaTV(probe, cfg.Port); p > 0 {
		url := fmt.Sprintf("http://127.0.0.1:%d", p)
		if headless {
			logf("发现已在运行的服务（端口 %d），headless 模式无需重复启动", p)
			return
		}
		if focusRunningNativeWindow() {
			logf("发现已在运行的应用窗口（端口 %d），已唤醒置顶", p)
			return
		}
		logf("发现已在运行的服务（端口 %d），打开原生应用窗口", p)
		curVer := readAppVersion(filepath.Join(baseDir, "app"))
		if !runNativeDesktopApp(cfg, p, url, iniPath, curVer, proxy, nil) {
			openWindow(url)
		}
		return
	}

	// 2) 单实例保护（同目录）
	if !acquireSingleInstance() {
		logf("同目录的另一个启动器正在启动中")
		messageBox("光影 · LuminaTV 正在启动中，请稍等几秒。\n如果窗口已经打开，直接使用即可。", "光影 · LuminaTV")
		return
	}

	nodeExe := nodeRuntimePath(baseDir)
	appDir := filepath.Join(baseDir, "app")
	serverJs := filepath.Join(appDir, "server.js")
	nextBin := filepath.Join(appDir, "node_modules", "next", "dist", "bin", "next")
	useStandalone := false
	if _, err := os.Stat(serverJs); err == nil {
		useStandalone = true
	}

	requiredFiles := []string{
		nodeExe,
		filepath.Join(appDir, ".next", "BUILD_ID"),
		filepath.Join(appDir, ".env"),
	}
	if useStandalone {
		requiredFiles = append(requiredFiles, serverJs)
	} else {
		requiredFiles = append(requiredFiles, nextBin)
	}
	for _, p := range requiredFiles {
		if _, err := os.Stat(p); err != nil {
			logf("便携包不完整，缺少: %s", p)
			messageBox("便携包不完整：\n"+p+"\n\n请重新解压完整的文件夹再运行。", "光影TV (LuminaTV) 便携版")
			return
		}
	}

	// 3) 选端口 + 起服务
	port := pickPort(cfg.Port)
	url := fmt.Sprintf("http://127.0.0.1:%d", port)
	logf("选用端口: %d (局域网访问: %v)", port, cfg.LAN)

	srvLogPath := filepath.Join(baseDir, "server.log")
	if st, err := os.Stat(srvLogPath); err == nil && st.Size() > logMaxBytes {
		os.Truncate(srvLogPath, 0)
	}
	srvLog, err := os.OpenFile(srvLogPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		srvLog = nil
		logf("无法创建 server.log: %v", err)
	}

	// 默认绑定 0.0.0.0 供本机与局域网访问；若 LuminaTV.ini 配置 lan=false 则仅绑定 127.0.0.1
	bindHost := "127.0.0.1"
	if cfg.LAN {
		bindHost = "0.0.0.0"
	}
	var cmd *exec.Cmd
	envList := buildEnv(proxy, port, appDir)
	if useStandalone {
		cmd = exec.Command(nodeExe, serverJs)
		envList = append(envList, "NODE_ENV=production", "PORT="+strconv.Itoa(port), "HOSTNAME="+bindHost)
	} else {
		cmd = exec.Command(nodeExe, nextBin, "start", "-H", bindHost, "-p", strconv.Itoa(port))
	}
	cmd.Dir = appDir
	cmd.Env = envList
	prepareServerCmd(cmd)
	if srvLog != nil {
		cmd.Stdout = srvLog
		cmd.Stderr = srvLog
		defer srvLog.Close()
	}
	if err := cmd.Start(); err != nil {
		logf("启动内置服务失败: %v", err)
		messageBox("无法启动内置服务：\n"+err.Error(), "光影 · LuminaTV")
		return
	}
	nodePid := cmd.Process.Pid
	logf("内置服务已启动 PID=%d", nodePid)
	attachJob(nodePid, cmd)

	procDone := make(chan error, 1)
	go func() { procDone <- cmd.Wait() }()

	// 4) 等就绪
	ready := false
	deadline := time.Now().Add(readyTimeout)
	for time.Now().Before(deadline) {
		select {
		case err := <-procDone:
			logf("服务进程提前退出: %v", err)
			messageBox("服务启动失败。\n请查看 server.log 了解原因。", "光影 · LuminaTV")
			return
		default:
		}
		if resp, err := probe.Get(url + "/api/status"); err == nil {
			resp.Body.Close()
			ready = true
			break
		}
		time.Sleep(pollInterval)
	}
	if !ready {
		logf("等待服务就绪超时（%v）", readyTimeout)
		stopServer(cmd, procDone)
		messageBox("服务启动超时。\n请查看 server.log 了解原因。", "光影 · LuminaTV")
		return
	}
	logf("服务就绪: %s", url)

	// 5) 后台静默检查 GitHub 新版本（不阻塞开窗）
	currentVer := readAppVersion(appDir)
	if !headless && cfg.UpdateRepo != "" {
		go func() {
			time.Sleep(4 * time.Second)
			checkGitHubUpdate(cfg.UpdateRepo, currentVer, proxy, false)
		}()
	}

	// 6) 开窗 + 守候（headless 开机自启模式：静默常驻后台，不弹浏览器窗口）
	if headless {
		logf("后台静默模式运行中：%s（局域网访问: %v）", url, cfg.LAN)
		runTrayLoop(port, cfg.LAN, url, iniPath, cfg.UpdateRepo, currentVer, proxy, procDone)
		stopServer(cmd, procDone)
		logf("=== 退出 ===")
		return
	}

	// 6) 开窗 + 守候（Windows 优先启动内嵌 WebView2 原生桌面窗；macOS / 兜底分支走原生或独立应用窗）
	if runNativeDesktopApp(cfg, port, url, iniPath, currentVer, proxy, procDone) {
		logf("正在停止服务")
		stopServer(cmd, procDone)
		logf("=== 退出 ===")
		return
	}

	t0 := time.Now()
	appCmd, usedApp := openWindow(url)
	if usedApp && appCmd != nil && appCmd.Process != nil {
		logf("应用窗口已打开 PID=%d", appCmd.Process.Pid)
		if waitWindowClose(appCmd, t0) {
			action := cfg.CloseAction
			if action == "ask" {
				action = askCloseAction(iniPath)
			}
			if action == "tray" {
				logf("用户选择最小化到托盘继续运行")
				runTrayLoop(port, cfg.LAN, url, iniPath, cfg.UpdateRepo, currentVer, proxy, procDone)
			}
			logf("正在停止服务")
			stopServer(cmd, procDone)
		}
	} else {
		logf("已用默认浏览器打开，转入托盘驻留")
		runTrayLoop(port, cfg.LAN, url, iniPath, cfg.UpdateRepo, currentVer, proxy, procDone)
		stopServer(cmd, procDone)
	}
	logf("=== 退出 ===")
}
