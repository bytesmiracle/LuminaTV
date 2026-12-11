package main

import (
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestScutilParse(t *testing.T) {
	// Mac 真机 scutil --proxy 的实际输出
	sample := `<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : localhost
  }
  ExcludeSimpleHostnames : 0
  FTPPassive : 1
  HTTPEnable : 1
  HTTPPort : 6789
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 6789
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
}
`
	capture := func(pattern string) string {
		re := regexp.MustCompile(pattern)
		m := re.FindStringSubmatch(sample)
		if len(m) < 2 { return "" }
		return strings.TrimSpace(m[1])
	}
	enabled := capture(`(?m)^\s*HTTPEnable\s*:\s*(\d+)`)
	host := capture(`(?m)^\s*HTTPProxy\s*:\s*(.+)$`)
	port := capture(`(?m)^\s*HTTPPort\s*:\s*(\d+)`)
	if enabled != "1" { t.Errorf("enabled = %q, want 1", enabled) }
	if host != "127.0.0.1" { t.Errorf("host = %q, want 127.0.0.1", host) }
	if port != "6789" { t.Errorf("port = %q, want 6789", port) }
	addr := host + ":" + port
	if !strings.Contains(addr, "://") { addr = "http://" + addr }
	if addr != "http://127.0.0.1:6789" { t.Errorf("addr = %q", addr) }
}

func TestScutilDisabled(t *testing.T) {
	sample := `<dictionary> {
  HTTPEnable : 0
  HTTPPort : 6789
  HTTPProxy : 127.0.0.1
}
`
	re := regexp.MustCompile(`(?m)^\s*HTTPEnable\s*:\s*(\d+)`)
	m := re.FindStringSubmatch(sample)
	if len(m) < 2 || strings.TrimSpace(m[1]) != "0" {
		t.Errorf("disabled parse failed: %v", m)
	}
}

func TestBuildEnvLoadsDotEnv(t *testing.T) {
	dir := t.TempDir()
	envContent := "# comment\nPASSWORD=123456\nDEFAULT_SOURCES=[{\"name\":\"A\",\"url\":\"https://a.test/vod\"}]\nDEFAULT_LIVE_SOURCES=[{\"name\":\"CCTV\",\"url\":\"https://b.test/live.m3u\"}]\nDEFAULT_SUBSCRIPTIONS=[{\"name\":\"auto\",\"url\":\"https://c.test/sub.json\",\"refreshDays\":1}]\n"
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte(envContent), 0644); err != nil {
		t.Fatal(err)
	}
	env := buildEnv("", 2028, dir)
	kv := make(map[string]string)
	for _, e := range env {
		if i := strings.IndexByte(e, '='); i > 0 {
			kv[e[:i]] = e[i+1:]
		}
	}
	if kv["PASSWORD"] != "123456" {
		t.Fatalf("PASSWORD = %q, want 123456", kv["PASSWORD"])
	}
	if !strings.Contains(kv["DEFAULT_SOURCES"], "https://a.test/vod") {
		t.Fatalf("DEFAULT_SOURCES missing: %q", kv["DEFAULT_SOURCES"])
	}
	if !strings.Contains(kv["DEFAULT_LIVE_SOURCES"], "https://b.test/live.m3u") {
		t.Fatalf("DEFAULT_LIVE_SOURCES missing: %q", kv["DEFAULT_LIVE_SOURCES"])
	}
	if !strings.Contains(kv["DEFAULT_SUBSCRIPTIONS"], "https://c.test/sub.json") {
		t.Fatalf("DEFAULT_SUBSCRIPTIONS missing: %q", kv["DEFAULT_SUBSCRIPTIONS"])
	}
}

func TestSelectBestLANIPSkipsVirtualAndVPN(t *testing.T) {
	cands := []lanCandidate{
		{name: "VMware Network Adapter VMnet8", ip: net.ParseIP("192.168.139.1")},
		{name: "VMware Network Adapter VMnet1", ip: net.ParseIP("192.168.66.1")},
		{name: "蓝牙网络连接", ip: net.ParseIP("169.254.151.50")},
		{name: "以太网", ip: net.ParseIP("169.254.159.244")},
		{name: "Tailscale", ip: net.ParseIP("100.94.113.98")},
		{name: "vEthernet (WSL)", ip: net.ParseIP("172.25.16.1")},
		{name: "本地连接", ip: net.ParseIP("2.0.0.1")},
		{name: "WLAN", ip: net.ParseIP("192.168.31.121")},
	}
	if got := selectBestLANIP(cands); got != "192.168.31.121" {
		t.Fatalf("selectBestLANIP = %q, want 192.168.31.121", got)
	}
	wiredAndWifi := []lanCandidate{
		{name: "WLAN", ip: net.ParseIP("192.168.31.121")},
		{name: "以太网", ip: net.ParseIP("192.168.31.88")},
	}
	if got := selectBestLANIP(wiredAndWifi); got != "192.168.31.88" {
		t.Fatalf("wired over wifi = %q, want 192.168.31.88", got)
	}
	if realIP := localLANIP(); realIP == "" {
		t.Fatalf("localLANIP() returned empty string")
	}
}

func TestReadAppVersionStripsUTF8BOM(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "lumina-version.txt"), []byte("\xef\xbb\xbf1.2.5\r\n"), 0644); err != nil {
		t.Fatal(err)
	}
	got := readAppVersion(dir)
	if got != "1.2.5" {
		t.Fatalf("readAppVersion() = %q, want 1.2.5", got)
	}
	if cmp := compareSemver("v1.2.5", got); cmp != 0 {
		t.Fatalf("compareSemver(v1.2.5, %q) = %d, want 0", got, cmp)
	}
}
