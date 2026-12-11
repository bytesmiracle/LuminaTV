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

type lanCandidate struct {
	name string
	ip   net.IP
}

func isVirtualOrTunnelIface(name string) bool {
	low := strings.ToLower(strings.TrimSpace(name))
	if low == "" {
		return false
	}
	virtualKeywords := []string{
		"vmware", "vmnet", "virtualbox", "vbox", "hyper-v", "vethernet",
		"wsl", "docker", "br-", "veth", "virbr",
		"tailscale", "zerotier", "wireguard", "wintun", "openvpn", "utun",
		"clash", "mihomo", "sing-box", "nekoray", "npcap", "hamachi", "radmin",
		"bluetooth", "蓝牙", "isatap", "teredo", "6to4", "awdl", "llw", "loopback",
	}
	for _, kw := range virtualKeywords {
		if strings.Contains(low, kw) {
			return true
		}
	}
	if strings.HasPrefix(low, "tun") || strings.HasPrefix(low, "tap") || strings.HasPrefix(low, "wg") {
		return true
	}
	return false
}

func scoreLANInterface(name string, ip4 net.IP) (int, bool) {
	if ip4 == nil || len(ip4) != net.IPv4len {
		return 0, false
	}
	if ip4.IsLoopback() || ip4.IsLinkLocalUnicast() || ip4.IsMulticast() || ip4.IsUnspecified() {
		return 0, false
	}
	// 排除 100.64.0.0/10（CGNAT / Tailscale 虚拟网段）与虚拟/VPN 网卡
	if ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127 {
		return -1, false
	}
	if isVirtualOrTunnelIface(name) {
		return -1, false
	}

	score := 0
	low := strings.ToLower(strings.TrimSpace(name))
	switch {
	case strings.Contains(low, "以太网") || strings.Contains(low, "ethernet") ||
		strings.HasPrefix(low, "eth") || strings.HasPrefix(low, "enp") ||
		strings.HasPrefix(low, "eno") || strings.HasPrefix(low, "ens"):
		score += 1200
	case strings.Contains(low, "wlan") || strings.Contains(low, "wi-fi") ||
		strings.Contains(low, "wifi") || strings.Contains(low, "wireless") ||
		strings.Contains(low, "无线") || strings.HasPrefix(low, "wlp"):
		score += 1100
	case low == "en0" || low == "en1" || strings.HasPrefix(low, "en"):
		score += 1150
	}

	switch {
	case ip4[0] == 192 && ip4[1] == 168:
		score += 300
	case ip4[0] == 10:
		score += 200
	case ip4[0] == 172 && ip4[1] >= 16 && ip4[1] <= 31:
		score += 150
	default:
		// 过滤非 RFC1918 的代理假 IP（如 2.0.0.1 / 198.18.0.1 等）
		return -1, false
	}
	return score, true
}

func selectBestLANIP(cands []lanCandidate) string {
	bestIP := "127.0.0.1"
	bestScore := -1
	for _, c := range cands {
		ip4 := c.ip.To4()
		score, ok := scoreLANInterface(c.name, ip4)
		if !ok {
			continue
		}
		if score > bestScore {
			bestScore = score
			bestIP = ip4.String()
		}
	}
	return bestIP
}

// localLANIP 优先选择物理有线/Wi-Fi 网卡上的 RFC1918 私网 IPv4，自动过滤 VMware / Tailscale / TUN / 蓝牙等虚拟地址
func localLANIP() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "127.0.0.1"
	}
	var cands []lanCandidate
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
			if ip == nil {
				continue
			}
			if ip4 := ip.To4(); ip4 != nil {
				cands = append(cands, lanCandidate{name: iface.Name, ip: ip4})
			}
		}
	}
	return selectBestLANIP(cands)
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
