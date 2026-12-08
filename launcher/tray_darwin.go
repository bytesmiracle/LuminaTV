//go:build darwin

package main

import (
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

func getScreenSize() (int, int) {
	out, err := exec.Command("osascript", "-e", `tell application "Finder" to get bounds of window of desktop`).Output()
	if err != nil {
		return 1440, 900
	}
	parts := strings.Split(strings.TrimSpace(string(out)), ",")
	if len(parts) == 4 {
		w, _ := strconv.Atoi(strings.TrimSpace(parts[2]))
		h, _ := strconv.Atoi(strings.TrimSpace(parts[3]))
		if w >= 800 && h >= 600 {
			return w, h
		}
	}
	return 1440, 900
}

func confirmYesNo(text, title string) bool {
	script := fmt.Sprintf(`display dialog "%s" with title "%s" buttons {"取消", "确定"} default button 2`,
		escapeAppleScript(text), escapeAppleScript(title))
	out, err := exec.Command("osascript", "-e", script).Output()
	return err == nil && strings.Contains(string(out), "确定")
}

func askCloseAction(iniPath string) string {
	script := `display dialog "关闭窗口后希望如何处理？" with title "光影TV (LuminaTV)" buttons {"直接退出", "后台运行（记住）", "后台运行"} default button 3`
	out, err := exec.Command("osascript", "-e", script).Output()
	if err != nil {
		return "exit"
	}
	s := string(out)
	if strings.Contains(s, "直接退出") {
		return "exit"
	}
	if strings.Contains(s, "记住") {
		persistCloseAction(iniPath, "tray")
	}
	return "tray"
}

func openExternalURL(u string) {
	_ = exec.Command("open", u).Start()
}

func captureWindowRect() (windowState, bool) {
	scripts := []string{
		`if application "Google Chrome" is running then tell application "Google Chrome" to get bounds of first window whose title contains "LuminaTV" or title contains "光影"`,
		`if application "Microsoft Edge" is running then tell application "Microsoft Edge" to get bounds of first window whose title contains "LuminaTV" or title contains "光影"`,
	}
	for _, s := range scripts {
		out, err := exec.Command("osascript", "-e", s).Output()
		if err != nil {
			continue
		}
		parts := strings.Split(strings.TrimSpace(string(out)), ",")
		if len(parts) == 4 {
			x, _ := strconv.Atoi(strings.TrimSpace(parts[0]))
			y, _ := strconv.Atoi(strings.TrimSpace(parts[1]))
			r, _ := strconv.Atoi(strings.TrimSpace(parts[2]))
			b, _ := strconv.Atoi(strings.TrimSpace(parts[3]))
			if r-x >= 640 && b-y >= 480 {
				return windowState{X: x, Y: y, Width: r - x, Height: b - y}, true
			}
		}
	}
	return windowState{}, false
}

func runTrayLoop(port int, lan bool, url, iniPath, updateRepo, currentVer, proxy string, procDone <-chan error) {
	// macOS 后台驻留等待服务进程退出（再次双击 LuminaTV.app 会直接开窗连入当前服务）
	logf("macOS 已转入后台继续运行：%s（局域网访问: %v）", url, lan)
	<-procDone
}
