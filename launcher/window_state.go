package main

import (
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
)

// windowState 记录上次关闭时的窗口位置与尺寸（持久化于 window-state.json）
type windowState struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

func matchesAppTitle(title string) bool {
	return strings.Contains(title, "LuminaTV") ||
		strings.Contains(title, "光影") ||
		strings.Contains(title, "LibreTV")
}

func defaultWindowState(screenW, screenH int) windowState {
	if screenW < 800 {
		screenW = 1920
	}
	if screenH < 600 {
		screenH = 1080
	}
	w := int(float64(screenW) * 0.85)
	h := int(float64(screenH) * 0.85)
	if w > 1440 {
		w = 1440
	}
	if h > 900 {
		h = 900
	}
	if w < 960 {
		w = 960
	}
	if h < 640 {
		h = 640
	}
	if w > screenW {
		w = screenW
	}
	if h > screenH {
		h = screenH
	}
	x := (screenW - w) / 2
	y := (screenH - h) / 2
	if x < 0 {
		x = 0
	}
	if y < 0 {
		y = 0
	}
	return windowState{X: x, Y: y, Width: w, Height: h}
}

func clampWindowState(ws windowState, screenW, screenH int) windowState {
	def := defaultWindowState(screenW, screenH)
	if ws.Width < 640 || ws.Height < 480 {
		return def
	}
	if screenW > 0 && ws.Width > screenW {
		ws.Width = screenW
	}
	if screenH > 0 && ws.Height > screenH {
		ws.Height = screenH
	}
	// 多显示器断开外接屏后防止窗口跑到可视区域之外
	if screenW > 0 && (ws.X < -ws.Width+120 || ws.X > screenW-120) {
		ws.X = (screenW - ws.Width) / 2
	}
	if screenH > 0 && (ws.Y < 0 || ws.Y > screenH-80) {
		ws.Y = (screenH - ws.Height) / 2
	}
	return ws
}

func windowStatePath() string {
	return filepath.Join(baseDir, "window-state.json")
}

func loadWindowState() windowState {
	sw, sh := getScreenSize()
	b, err := os.ReadFile(windowStatePath())
	if err != nil {
		return defaultWindowState(sw, sh)
	}
	var ws windowState
	if err := json.Unmarshal(b, &ws); err != nil {
		return defaultWindowState(sw, sh)
	}
	return clampWindowState(ws, sw, sh)
}

func saveWindowState(ws windowState) {
	if ws.Width < 640 || ws.Height < 480 {
		return
	}
	b, err := json.MarshalIndent(ws, "", "  ")
	if err != nil {
		return
	}
	_ = os.WriteFile(windowStatePath(), b, 0644)
}

// localLANIP 返回首个非回环 IPv4 局域网地址，供托盘菜单展示
func localLANIP() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "127.0.0.1"
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() {
				continue
			}
			ip4 := ip.To4()
			if ip4 != nil {
				return ip4.String()
			}
		}
	}
	return "127.0.0.1"
}

// persistCloseAction 将用户选择的默认关窗行为写回 LuminaTV.ini
func persistCloseAction(iniPath, action string) {
	b, err := os.ReadFile(iniPath)
	if err != nil {
		return
	}
	lines := strings.Split(string(b), "\n")
	found := false
	for i, line := range lines {
		trim := strings.TrimSpace(line)
		if strings.HasPrefix(strings.ToLower(trim), "close_action=") {
			lines[i] = "close_action=" + action
			found = true
			break
		}
	}
	if !found {
		lines = append(lines, "", "close_action="+action)
	}
	_ = os.WriteFile(iniPath, []byte(strings.Join(lines, "\n")), 0644)
}
