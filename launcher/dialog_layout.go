package main

// 对话框纯几何与状态映射逻辑（独立于 Win32 API，便于跨平台单元测试）。

type closeOutcome struct {
	Action           string
	PersistAction    string
	InMemoryAction   string
	ShouldHideToTray bool
	ShouldExit       bool
}

// resolveCloseOutcome 根据自绘关窗确认框的选择结果（tray / exit / cancel）与“记住选择”复选框状态，
// 统一推导下一步行为以及是否同步写入 ini 和内存配置。
func resolveCloseOutcome(choice string, remember bool) closeOutcome {
	switch choice {
	case "tray":
		out := closeOutcome{Action: "tray", ShouldHideToTray: true}
		if remember {
			out.PersistAction = "tray"
			out.InMemoryAction = "tray"
		}
		return out
	case "exit":
		out := closeOutcome{Action: "exit", ShouldExit: true}
		if remember {
			out.PersistAction = "exit"
			out.InMemoryAction = "exit"
		}
		return out
	default:
		return closeOutcome{Action: "cancel"}
	}
}

type rectBox struct {
	Left, Top, Right, Bottom int32
}

func (r rectBox) contains(x, y int32) bool {
	return x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom
}

type dialogHitZones struct {
	HeaderClose rectBox
	HeaderDrag  rectBox
	Checkbox    rectBox
	Primary     rectBox
	Secondary   rectBox
}

// computeDialogGeometry 计算自绘暗色弹窗在给定尺寸与 DPI 下的各交互区域与总高度。
func computeDialogGeometry(width, headerH, pad, bodyBottom int32, hasCheckbox, hasSecondary bool, scale func(int) int32) (height int32, zones dialogHitZones) {
	closeBtnW := scale(42)
	zones.HeaderClose = rectBox{Left: width - closeBtnW, Top: 0, Right: width, Bottom: headerH}
	zones.HeaderDrag = rectBox{Left: 0, Top: 0, Right: width - closeBtnW, Bottom: headerH}

	y := bodyBottom
	if hasCheckbox {
		y += scale(14)
		cbH := scale(26)
		zones.Checkbox = rectBox{Left: pad, Top: y, Right: width - pad, Bottom: y + cbH}
		y += cbH
	}

	y += scale(20)
	btnH := scale(36)
	primaryW := scale(124)
	if !hasSecondary {
		primaryW = scale(108)
	}
	zones.Primary = rectBox{
		Left:   width - pad - primaryW,
		Top:    y,
		Right:  width - pad,
		Bottom: y + btnH,
	}

	if hasSecondary {
		secW := scale(124)
		gap := scale(10)
		zones.Secondary = rectBox{
			Left:   zones.Primary.Left - gap - secW,
			Top:    y,
			Right:  zones.Primary.Left - gap,
			Bottom: y + btnH,
		}
	}

	height = y + btnH + scale(20)
	return height, zones
}
