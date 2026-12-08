package main

import (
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
	envContent := "# comment\nPASSWORD=123456\nDEFAULT_SOURCES=[{\"name\":\"A\",\"url\":\"https://a.test/vod\"}]\nDEFAULT_LIVE_SOURCES=[{\"name\":\"体育直播\",\"url\":\"http://127.0.0.1:8080/sports.m3u\"},{\"name\":\"CCTV\",\"url\":\"https://b.test/live.m3u\"}]\nDEFAULT_SUBSCRIPTIONS=[{\"name\":\"auto\",\"url\":\"https://c.test/sub.json\",\"refreshDays\":1}]\n"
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
	if !strings.Contains(kv["DEFAULT_LIVE_SOURCES"], "127.0.0.1:2028/sports.m3u") || !strings.Contains(kv["DEFAULT_LIVE_SOURCES"], "https://b.test/live.m3u") {
		t.Fatalf("DEFAULT_LIVE_SOURCES port rewrite or merge failed: %q", kv["DEFAULT_LIVE_SOURCES"])
	}
	if !strings.Contains(kv["DEFAULT_SUBSCRIPTIONS"], "https://c.test/sub.json") {
		t.Fatalf("DEFAULT_SUBSCRIPTIONS missing: %q", kv["DEFAULT_SUBSCRIPTIONS"])
	}
}
