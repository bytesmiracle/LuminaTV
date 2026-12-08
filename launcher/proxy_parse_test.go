package main

import (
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
