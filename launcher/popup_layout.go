package main

import (
	"strings"
)

// sanitizePopupRelativeURL 仅允许同源相对路径（以单斜杠 / 开头且非 //），防止恶意打开外站地址。
func sanitizePopupRelativeURL(raw string) (string, bool) {
	u := strings.TrimSpace(raw)
	if u == "" || !strings.HasPrefix(u, "/") || strings.HasPrefix(u, "//") {
		return "", false
	}
	if strings.ContainsAny(u, "\r\n\x00") {
		return "", false
	}
	return u, true
}

func clampInt(v, minV, maxV int) int {
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}

// computePopupGeometry 计算独立弹出窗口在工作区内的位置与尺寸：
// - anchorBottomRight=true 时贴右下角留 24px 边距（适合置顶小窗与音乐条）；
// - 否则在工作区内居中（适合大播放器窗口）。
func computePopupGeometry(workLeft, workTop, workRight, workBottom, reqW, reqH int, anchorBottomRight bool) (x, y, w, h int) {
	workW := workRight - workLeft
	workH := workBottom - workTop
	if workW < 400 {
		workW = 1280
	}
	if workH < 300 {
		workH = 720
	}
	w = clampInt(reqW, 300, workW-24)
	h = clampInt(reqH, 56, workH-24)
	if anchorBottomRight {
		x = workRight - w - 24
		y = workBottom - h - 24
	} else {
		x = workLeft + (workW-w)/2
		y = workTop + (workH-h)/2
	}
	if x < workLeft+8 {
		x = workLeft + 8
	}
	if y < workTop+8 {
		y = workTop + 8
	}
	return x, y, w, h
}

// normalizePopupTypeID 严格限定独立播放器仅允许 4 个单例类型：vod / live / shorts / music。
func normalizePopupTypeID(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "live", "mini-live":
		return "live"
	case "shorts", "short":
		return "shorts"
	case "music":
		return "music"
	default:
		return "vod"
	}
}

// clampRectToWorkArea 将窗口矩形严格限制在显示器工作区内（排除任务栏），
// 严格保持窗口原始宽高不变，仅平移坐标，防止拖拽时窗口被压缩或拖出屏幕/覆盖任务栏。
func clampRectToWorkArea(left, top, right, bottom, workLeft, workTop, workRight, workBottom int) (nl, nt, nr, nb int) {
	w := right - left
	h := bottom - top
	nl = left
	nt = top
	if w <= workRight-workLeft {
		if nl < workLeft {
			nl = workLeft
		}
		if nl+w > workRight {
			nl = workRight - w
		}
	}
	if h <= workBottom-workTop {
		if nt < workTop {
			nt = workTop
		}
		if nt+h > workBottom {
			nt = workBottom - h
		}
	}
	return nl, nt, nl + w, nt + h
}
