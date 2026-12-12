package main

import "testing"

func TestSanitizePopupRelativeURL(t *testing.T) {
	valid := []string{"/watch?source=a&id=1&standalone=1", "/player-pop?mode=music", "/live"}
	for _, u := range valid {
		got, ok := sanitizePopupRelativeURL(u)
		if !ok || got != u {
			t.Fatalf("expected valid URL %q, got (%q, %v)", u, got, ok)
		}
	}
	invalid := []string{"", "https://evil.com/x", "//evil.com/x", "javascript:alert(1)", "/watch\r\nHost:x"}
	for _, u := range invalid {
		if _, ok := sanitizePopupRelativeURL(u); ok {
			t.Fatalf("expected invalid URL %q to be rejected", u)
		}
	}
}

func TestComputePopupGeometry(t *testing.T) {
	x, y, w, h := computePopupGeometry(0, 0, 1920, 1040, 1180, 700, false)
	if w != 1180 || h != 700 || x != 370 || y != 170 {
		t.Fatalf("unexpected centered geometry: (%d,%d %dx%d)", x, y, w, h)
	}
	bx, by, bw, bh := computePopupGeometry(0, 0, 1920, 1040, 420, 270, true)
	if bw != 420 || bh != 270 || bx != 1920-420-24 || by != 1040-270-24 {
		t.Fatalf("unexpected bottom-right geometry: (%d,%d %dx%d)", bx, by, bw, bh)
	}
	_, _, cw, ch := computePopupGeometry(0, 0, 800, 600, 2000, 10, true)
	if cw != 776 || ch != 56 {
		t.Fatalf("expected clamped dimensions 776x56, got %dx%d", cw, ch)
	}
}

func TestClampRectToWorkArea(t *testing.T) {
	// 尝试拖入任务栏（workBottom=1040，bottom=1080）→ 必须钳位回 1040 以上
	l, top, r, b := clampRectToWorkArea(500, 1020, 900, 1072, 0, 0, 1920, 1040)
	if l != 500 || r != 900 || b != 1040 || top != 1040-52 {
		t.Fatalf("expected taskbar clamp (500,988,900,1040), got (%d,%d,%d,%d)", l, top, r, b)
	}
	// 尝试拖出左/上边缘
	l2, t2, r2, b2 := clampRectToWorkArea(-80, -30, 320, 22, 0, 0, 1920, 1040)
	if l2 != 0 || t2 != 0 || r2 != 400 || b2 != 52 {
		t.Fatalf("expected top-left clamp (0,0,400,52), got (%d,%d,%d,%d)", l2, t2, r2, b2)
	}
	// 尝试拖出右边缘
	l3, t3, r3, b3 := clampRectToWorkArea(1700, 100, 2100, 152, 0, 0, 1920, 1040)
	if l3 != 1520 || r3 != 1920 || t3 != 100 || b3 != 152 {
		t.Fatalf("expected right clamp (1520,100,1920,152), got (%d,%d,%d,%d)", l3, t3, r3, b3)
	}
}

func TestNormalizePopupTypeID(t *testing.T) {
	cases := map[string]string{
		"vod":       "vod",
		"mini-vod":  "vod",
		"live":      "live",
		"mini-live": "live",
		"shorts":    "shorts",
		"music":     "music",
		"unknown":   "vod",
	}
	for in, want := range cases {
		if got := normalizePopupTypeID(in); got != want {
			t.Fatalf("normalizePopupTypeID(%q) = %q, want %q", in, got, want)
		}
	}
}
