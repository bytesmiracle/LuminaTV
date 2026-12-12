package main

import "testing"

func TestResolveCloseOutcome(t *testing.T) {
	trayOnce := resolveCloseOutcome("tray", false)
	if !trayOnce.ShouldHideToTray || trayOnce.ShouldExit || trayOnce.PersistAction != "" || trayOnce.InMemoryAction != "" {
		t.Fatalf("unexpected trayOnce outcome: %+v", trayOnce)
	}

	trayRemember := resolveCloseOutcome("tray", true)
	if !trayRemember.ShouldHideToTray || trayRemember.PersistAction != "tray" || trayRemember.InMemoryAction != "tray" {
		t.Fatalf("unexpected trayRemember outcome: %+v", trayRemember)
	}

	exitRemember := resolveCloseOutcome("exit", true)
	if !exitRemember.ShouldExit || exitRemember.PersistAction != "exit" || exitRemember.InMemoryAction != "exit" {
		t.Fatalf("unexpected exitRemember outcome: %+v", exitRemember)
	}

	cancelled := resolveCloseOutcome("cancel", true)
	if cancelled.Action != "cancel" || cancelled.ShouldHideToTray || cancelled.ShouldExit || cancelled.PersistAction != "" {
		t.Fatalf("cancel must never persist or close/minimize: %+v", cancelled)
	}
}

func TestComputeDialogGeometry(t *testing.T) {
	scale := func(v int) int32 { return int32(v) }
	h, z := computeDialogGeometry(440, 40, 24, 128, true, true, scale)
	if h <= 128 {
		t.Fatalf("expected total height > bodyBottom, got %d", h)
	}
	if z.Secondary.Right >= z.Primary.Left {
		t.Fatalf("expected secondary button cleanly left of primary: sec=%+v pri=%+v", z.Secondary, z.Primary)
	}
	if !z.HeaderClose.contains(425, 20) || z.HeaderDrag.contains(425, 20) {
		t.Fatalf("close button & drag zone overlap or miss: close=%+v drag=%+v", z.HeaderClose, z.HeaderDrag)
	}
	if !z.Checkbox.contains(32, z.Checkbox.Top+10) {
		t.Fatalf("expected checkbox hit rect to contain left label row: %+v", z.Checkbox)
	}
}
