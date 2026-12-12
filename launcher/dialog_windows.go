//go:build windows

package main

import (
	"runtime"
	"sync"
	"syscall"
	"unsafe"
)

const (
	darkDialogClassName   = "LuminaTVDarkDialogClass"
	wmKeyDown             = 0x0100
	wmAppForceCloseDialog = wmUser + 6

	wsExTopMost    = 0x00000008
	wsExToolWindow = 0x00000080

	vkTab    = 0x09
	vkReturn = 0x0D
	vkEscape = 0x1B
	vkSpace  = 0x20
	vkLeft   = 0x25
	vkRight  = 0x27

	dtCenter     = 0x0001
	dtVCenter    = 0x0004
	dtWordBreak  = 0x0010
	dtSingleLine = 0x0020
	dtCalcRect   = 0x0400

	dlgHitNone      = 0
	dlgHitClose     = 1
	dlgHitCheckbox  = 2
	dlgHitPrimary   = 3
	dlgHitSecondary = 4
)

var (
	procEnableWindow   = user32.NewProc("EnableWindow")
	procSetCapture     = user32.NewProc("SetCapture")
	procReleaseCapture = user32.NewProc("ReleaseCapture")
	procGetDC          = user32.NewProc("GetDC")
	procReleaseDC      = user32.NewProc("ReleaseDC")
	procMoveToEx       = gdi32.NewProc("MoveToEx")
	procLineTo         = gdi32.NewProc("LineTo")

	dialogClassOnce sync.Once
	dialogStateMu   sync.RWMutex
	dialogStates    = map[uintptr]*darkDialogState{}
)

type darkDialogSpec struct {
	ownerHwnd       uintptr
	iconSmall       uintptr
	title           string
	heading         string
	body            string
	checkboxLabel   string
	checkboxChecked bool
	primaryLabel    string
	primaryValue    string
	secondaryLabel  string
	secondaryValue  string
	cancelValue     string
	allowCancel     bool
	badgeGlyph      string
	activeHwndOut   *uintptr
}

type darkDialogResult struct {
	Action  string
	Checked bool
}

type darkDialogState struct {
	hwnd       uintptr
	spec       darkDialogSpec
	dpi        int
	width      int32
	height     int32
	headerH    int32
	pad        int32
	bodyRc     winRect
	zones      dialogHitZones
	checked    bool
	hoverHit   int
	pressedHit int
	focusBtn   int // 0=primary, 1=secondary
	tracking   bool
	done       bool
	result     string
}

func registerDarkDialogClass() {
	dialogClassOnce.Do(func() {
		clsPtr, _ := syscall.UTF16PtrFromString(darkDialogClassName)
		wc := wndClassEx{
			CbSize:        uint32(unsafe.Sizeof(wndClassEx{})),
			LpfnWndProc:   syscall.NewCallback(darkDialogWndProc),
			LpszClassName: clsPtr,
		}
		procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
	})
}

func getDialogState(hwnd uintptr) *darkDialogState {
	dialogStateMu.RLock()
	st := dialogStates[hwnd]
	dialogStateMu.RUnlock()
	return st
}

func (st *darkDialogState) scale(px int) int32 {
	return int32(scalePx(px, st.dpi))
}

func (st *darkDialogState) hitTest(x, y int32) int {
	if st.spec.allowCancel && st.zones.HeaderClose.contains(x, y) {
		return dlgHitClose
	}
	if st.spec.checkboxLabel != "" && st.zones.Checkbox.contains(x, y) {
		return dlgHitCheckbox
	}
	if st.zones.Primary.contains(x, y) {
		return dlgHitPrimary
	}
	if st.spec.secondaryLabel != "" && st.zones.Secondary.contains(x, y) {
		return dlgHitSecondary
	}
	return dlgHitNone
}

func (st *darkDialogState) finish(action string) {
	if st.done {
		return
	}
	st.done = true
	st.result = action
	if st.spec.ownerHwnd != 0 {
		procEnableWindow.Call(st.spec.ownerHwnd, 1)
	}
	procDestroyWindow.Call(st.hwnd)
}

func (st *darkDialogState) measureLayout() {
	dpi := st.dpi
	if dpi <= 0 {
		dpi = 96
	}
	st.headerH = st.scale(40)
	st.pad = st.scale(24)
	st.width = st.scale(444)

	textLeft := int32(st.pad)
	if st.spec.badgeGlyph != "" {
		textLeft = st.pad + st.scale(46)
	}
	bodyW := st.width - st.pad - textLeft
	if bodyW < st.scale(180) {
		bodyW = st.scale(180)
	}

	bodyTop := st.headerH + st.scale(20) + st.scale(34)
	if st.spec.badgeGlyph == "" {
		bodyTop = st.headerH + st.scale(20) + st.scale(30)
	}

	measuredH := st.scale(40)
	if st.spec.body != "" {
		hdc, _, _ := procGetDC.Call(0)
		if hdc != 0 {
			fontFace, _ := syscall.UTF16PtrFromString("Microsoft YaHei UI")
			bodyFont, _, _ := procCreateFontW.Call(
				^uintptr(scalePx(13, dpi)-1), 0, 0, 0, 400, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(fontFace)),
			)
			var oldFont uintptr
			if bodyFont != 0 {
				oldFont, _, _ = procSelectObject.Call(hdc, bodyFont)
			}
			if u16, err := syscall.UTF16FromString(st.spec.body); err == nil {
				rc := winRect{Left: 0, Top: 0, Right: bodyW, Bottom: 0}
				procDrawTextW.Call(hdc, uintptr(unsafe.Pointer(&u16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&rc)), dtWordBreak|dtCalcRect)
				if rc.Bottom > 0 {
					measuredH = rc.Bottom + st.scale(2)
				}
			}
			if oldFont != 0 {
				procSelectObject.Call(hdc, oldFont)
			}
			if bodyFont != 0 {
				procDeleteObject.Call(bodyFont)
			}
			procReleaseDC.Call(0, hdc)
		}
	} else {
		measuredH = 0
	}

	st.bodyRc = winRect{
		Left:   textLeft,
		Top:    bodyTop,
		Right:  st.width - st.pad,
		Bottom: bodyTop + measuredH,
	}

	st.height, st.zones = computeDialogGeometry(
		st.width,
		st.headerH,
		st.pad,
		st.bodyRc.Bottom,
		st.spec.checkboxLabel != "",
		st.spec.secondaryLabel != "",
		st.scale,
	)
}

func fillRoundedCard(hdc uintptr, rc winRect, fillCol, borderCol uintptr, radius int32) {
	br, _, _ := procCreateSolidBrush.Call(fillCol)
	pen, _, _ := procCreatePen.Call(0, 1, borderCol)
	oldBr, _, _ := procSelectObject.Call(hdc, br)
	oldPn, _, _ := procSelectObject.Call(hdc, pen)
	procRoundRect.Call(hdc, uintptr(rc.Left), uintptr(rc.Top), uintptr(rc.Right), uintptr(rc.Bottom), uintptr(radius), uintptr(radius))
	procSelectObject.Call(hdc, oldBr)
	procSelectObject.Call(hdc, oldPn)
	procDeleteObject.Call(br)
	procDeleteObject.Call(pen)
}

func (st *darkDialogState) paint(hdc uintptr) {
	w := int(st.width)
	h := int(st.height)
	dpi := st.dpi
	if w <= 0 || h <= 0 {
		return
	}

	memDC, _, _ := procCreateCompatibleDC.Call(hdc)
	if memDC == 0 {
		return
	}
	defer procDeleteDC.Call(memDC)

	bmp, _, _ := procCreateCompatibleBitmap.Call(hdc, uintptr(w), uintptr(h))
	if bmp == 0 {
		return
	}
	defer procDeleteObject.Call(bmp)

	oldBmp, _, _ := procSelectObject.Call(memDC, bmp)
	defer procSelectObject.Call(memDC, oldBmp)

	// 主体暗色背景与 1px 边框（匹配 LuminaTV 深色界面）
	bgBrush, _, _ := procCreateSolidBrush.Call(colorRef(15, 20, 32)) // #0F1420
	fullRc := winRect{0, 0, int32(w), int32(h)}
	procFillRect.Call(memDC, uintptr(unsafe.Pointer(&fullRc)), bgBrush)
	procDeleteObject.Call(bgBrush)

	// 顶栏（可拖拽）
	hdrBrush, _, _ := procCreateSolidBrush.Call(colorRef(11, 15, 25)) // #0B0F19
	hdrRc := winRect{0, 0, int32(w), st.headerH}
	procFillRect.Call(memDC, uintptr(unsafe.Pointer(&hdrRc)), hdrBrush)
	procDeleteObject.Call(hdrBrush)

	sepBrush, _, _ := procCreateSolidBrush.Call(colorRef(30, 41, 59)) // #1E293B
	sepRc := winRect{0, st.headerH - 1, int32(w), st.headerH}
	procFillRect.Call(memDC, uintptr(unsafe.Pointer(&sepRc)), sepBrush)
	procDeleteObject.Call(sepBrush)

	// 外边框 1px 描边
	framePen, _, _ := procCreatePen.Call(0, 1, colorRef(45, 58, 79))
	oldFrPen, _, _ := procSelectObject.Call(memDC, framePen)
	procMoveToEx.Call(memDC, 0, 0, 0)
	procLineTo.Call(memDC, uintptr(w-1), 0)
	procLineTo.Call(memDC, uintptr(w-1), uintptr(h-1))
	procLineTo.Call(memDC, 0, uintptr(h-1))
	procLineTo.Call(memDC, 0, 0)
	procSelectObject.Call(memDC, oldFrPen)
	procDeleteObject.Call(framePen)

	procSetBkMode.Call(memDC, 1) // TRANSPARENT

	fontFace, _ := syscall.UTF16PtrFromString("Microsoft YaHei UI")
	hdrFont, _, _ := procCreateFontW.Call(^uintptr(scalePx(12, dpi)-1), 0, 0, 0, 600, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(fontFace)))
	headFont, _, _ := procCreateFontW.Call(^uintptr(scalePx(16, dpi)-1), 0, 0, 0, 700, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(fontFace)))
	bodyFont, _, _ := procCreateFontW.Call(^uintptr(scalePx(13, dpi)-1), 0, 0, 0, 400, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(fontFace)))
	btnFont, _, _ := procCreateFontW.Call(^uintptr(scalePx(13, dpi)-1), 0, 0, 0, 600, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(fontFace)))
	if hdrFont != 0 {
		defer procDeleteObject.Call(hdrFont)
	}
	if headFont != 0 {
		defer procDeleteObject.Call(headFont)
	}
	if bodyFont != 0 {
		defer procDeleteObject.Call(bodyFont)
	}
	if btnFont != 0 {
		defer procDeleteObject.Call(btnFont)
	}

	// 顶栏品牌图标与标题
	iconSz := st.scale(16)
	iconX := st.scale(14)
	iconY := (st.headerH - iconSz) / 2
	if st.spec.iconSmall != 0 {
		procDrawIconEx.Call(memDC, uintptr(iconX), uintptr(iconY), st.spec.iconSmall, uintptr(iconSz), uintptr(iconSz), 0, 0, 3)
	}
	titleLeft := iconX
	if st.spec.iconSmall != 0 {
		titleLeft = iconX + iconSz + st.scale(8)
	}
	oldFont, _, _ := procSelectObject.Call(memDC, hdrFont)
	defer procSelectObject.Call(memDC, oldFont)

	if u16, err := syscall.UTF16FromString(st.spec.title); err == nil {
		procSetTextColor.Call(memDC, colorRef(203, 213, 225))
		tRc := winRect{Left: titleLeft, Top: 0, Right: st.zones.HeaderClose.Left - st.scale(8), Bottom: st.headerH}
		procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&u16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&tRc)), dtSingleLine|dtVCenter)
	}

	// 顶栏关闭按钮
	if st.spec.allowCancel {
		cRc := winRect{
			Left:   st.zones.HeaderClose.Left + 1,
			Top:    1,
			Right:  st.zones.HeaderClose.Right - 1,
			Bottom: st.zones.HeaderClose.Bottom - 1,
		}
		if st.hoverHit == dlgHitClose {
			fillCol := colorRef(225, 29, 72)
			if st.pressedHit == dlgHitClose {
				fillCol = colorRef(190, 18, 60)
			}
			cBr, _, _ := procCreateSolidBrush.Call(fillCol)
			procFillRect.Call(memDC, uintptr(unsafe.Pointer(&cRc)), cBr)
			procDeleteObject.Call(cBr)
			procSetTextColor.Call(memDC, colorRef(255, 255, 255))
		} else {
			procSetTextColor.Call(memDC, colorRef(148, 163, 184))
		}
		if gU16, err := syscall.UTF16FromString("✕"); err == nil {
			procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&gU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&cRc)), dtSingleLine|dtVCenter|dtCenter)
		}
	}

	// 正文：琥珀色徽章 + 主标题
	contentTop := st.headerH + st.scale(20)
	textLeft := st.pad
	if st.spec.badgeGlyph != "" {
		badgeSz := st.scale(34)
		badgeRc := winRect{
			Left:   st.pad,
			Top:    contentTop,
			Right:  st.pad + badgeSz,
			Bottom: contentTop + badgeSz,
		}
		fillRoundedCard(memDC, badgeRc, colorRef(48, 35, 14), colorRef(180, 115, 16), st.scale(10))
		procSelectObject.Call(memDC, headFont)
		procSetTextColor.Call(memDC, colorRef(245, 158, 11))
		if bU16, err := syscall.UTF16FromString(st.spec.badgeGlyph); err == nil {
			procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&bU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&badgeRc)), dtSingleLine|dtVCenter|dtCenter)
		}
		textLeft = st.pad + badgeSz + st.scale(12)
	}

	if st.spec.heading != "" {
		procSelectObject.Call(memDC, headFont)
		procSetTextColor.Call(memDC, colorRef(248, 250, 252))
		hRc := winRect{Left: textLeft, Top: contentTop, Right: st.width - st.pad, Bottom: contentTop + st.scale(30)}
		if hU16, err := syscall.UTF16FromString(st.spec.heading); err == nil {
			procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&hU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&hRc)), dtSingleLine|dtVCenter)
		}
	}

	if st.spec.body != "" {
		procSelectObject.Call(memDC, bodyFont)
		procSetTextColor.Call(memDC, colorRef(148, 163, 184))
		bRc := st.bodyRc
		if bU16, err := syscall.UTF16FromString(st.spec.body); err == nil {
			procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&bU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&bRc)), dtWordBreak)
		}
	}

	// 记住选择复选框
	if st.spec.checkboxLabel != "" {
		boxSz := st.scale(16)
		boxTop := st.zones.Checkbox.Top + (st.zones.Checkbox.Bottom-st.zones.Checkbox.Top-boxSz)/2
		boxRc := winRect{
			Left:   st.zones.Checkbox.Left,
			Top:    boxTop,
			Right:  st.zones.Checkbox.Left + boxSz,
			Bottom: boxTop + boxSz,
		}
		if st.checked {
			fillRoundedCard(memDC, boxRc, colorRef(245, 158, 11), colorRef(251, 191, 36), st.scale(4))
			ckPen, _, _ := procCreatePen.Call(0, uintptr(maxInt32(1, st.scale(2))), colorRef(11, 14, 20))
			oldCk, _, _ := procSelectObject.Call(memDC, ckPen)
			p1x := int(boxRc.Left) + int(st.scale(3))
			p1y := int(boxRc.Top) + int(st.scale(8))
			p2x := int(boxRc.Left) + int(st.scale(7))
			p2y := int(boxRc.Top) + int(st.scale(12))
			p3x := int(boxRc.Left) + int(st.scale(13))
			p3y := int(boxRc.Top) + int(st.scale(4))
			procMoveToEx.Call(memDC, uintptr(p1x), uintptr(p1y), 0)
			procLineTo.Call(memDC, uintptr(p2x), uintptr(p2y))
			procLineTo.Call(memDC, uintptr(p3x), uintptr(p3y))
			procSelectObject.Call(memDC, oldCk)
			procDeleteObject.Call(ckPen)
		} else {
			borderCol := colorRef(71, 85, 105)
			if st.hoverHit == dlgHitCheckbox {
				borderCol = colorRef(245, 158, 11)
			}
			fillRoundedCard(memDC, boxRc, colorRef(11, 15, 25), borderCol, st.scale(4))
		}
		procSelectObject.Call(memDC, bodyFont)
		if st.hoverHit == dlgHitCheckbox || st.checked {
			procSetTextColor.Call(memDC, colorRef(241, 245, 249))
		} else {
			procSetTextColor.Call(memDC, colorRef(203, 213, 225))
		}
		lblRc := winRect{
			Left:   boxRc.Right + st.scale(9),
			Top:    st.zones.Checkbox.Top,
			Right:  st.zones.Checkbox.Right,
			Bottom: st.zones.Checkbox.Bottom,
		}
		if lU16, err := syscall.UTF16FromString(st.spec.checkboxLabel); err == nil {
			procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&lU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&lblRc)), dtSingleLine|dtVCenter)
		}
	}

	// 底部操作按钮
	procSelectObject.Call(memDC, btnFont)
	rad := st.scale(8)
	if st.spec.secondaryLabel != "" {
		secRc := winRect{st.zones.Secondary.Left, st.zones.Secondary.Top, st.zones.Secondary.Right, st.zones.Secondary.Bottom}
		fillCol := colorRef(26, 34, 52)
		borderCol := colorRef(51, 65, 85)
		txtCol := colorRef(226, 232, 240)
		if st.pressedHit == dlgHitSecondary {
			fillCol = colorRef(38, 49, 73)
			borderCol = colorRef(239, 68, 68)
			txtCol = colorRef(255, 255, 255)
		} else if st.hoverHit == dlgHitSecondary {
			fillCol = colorRef(34, 45, 67)
			borderCol = colorRef(100, 116, 139)
			txtCol = colorRef(255, 255, 255)
		} else if st.focusBtn == 1 {
			borderCol = colorRef(148, 163, 184)
		}
		fillRoundedCard(memDC, secRc, fillCol, borderCol, rad)
		procSetTextColor.Call(memDC, txtCol)
		if sU16, err := syscall.UTF16FromString(st.spec.secondaryLabel); err == nil {
			procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&sU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&secRc)), dtSingleLine|dtVCenter|dtCenter)
		}
	}

	priRc := winRect{st.zones.Primary.Left, st.zones.Primary.Top, st.zones.Primary.Right, st.zones.Primary.Bottom}
	priFill := colorRef(245, 158, 11) // #F59E0B
	priBorder := colorRef(251, 191, 36)
	if st.pressedHit == dlgHitPrimary {
		priFill = colorRef(217, 119, 6)
		priBorder = colorRef(245, 158, 11)
	} else if st.hoverHit == dlgHitPrimary {
		priFill = colorRef(251, 191, 36)
		priBorder = colorRef(252, 211, 77)
	} else if st.focusBtn == 0 {
		priBorder = colorRef(254, 243, 199)
	}
	fillRoundedCard(memDC, priRc, priFill, priBorder, rad)
	procSetTextColor.Call(memDC, colorRef(11, 14, 20))
	if pU16, err := syscall.UTF16FromString(st.spec.primaryLabel); err == nil {
		procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(&pU16[0])), ^uintptr(0), uintptr(unsafe.Pointer(&priRc)), dtSingleLine|dtVCenter|dtCenter)
	}

	procBitBlt.Call(hdc, 0, 0, uintptr(w), uintptr(h), memDC, 0, 0, 0x00CC0020)
}

func maxInt32(a, b int32) int32 {
	if a > b {
		return a
	}
	return b
}

func darkDialogWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	st := getDialogState(hwnd)
	if st == nil {
		r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
		return r
	}

	switch msg {
	case wmNcHitTest:
		pt := winPoint{X: int32(int16(lParam & 0xffff)), Y: int32(int16((lParam >> 16) & 0xffff))}
		procScreenToClient.Call(hwnd, uintptr(unsafe.Pointer(&pt)))
		if st.zones.HeaderDrag.contains(pt.X, pt.Y) {
			return htCaption
		}
		return htClient
	case wmMouseMove:
		if !st.tracking {
			tme := trackMouseEventStruct{
				CbSize:    uint32(unsafe.Sizeof(trackMouseEventStruct{})),
				DwFlags:   2, // TME_LEAVE
				HwndTrack: hwnd,
			}
			procTrackMouseEvent.Call(uintptr(unsafe.Pointer(&tme)))
			st.tracking = true
		}
		x := int32(int16(lParam & 0xffff))
		y := int32(int16((lParam >> 16) & 0xffff))
		hit := st.hitTest(x, y)
		if hit != st.hoverHit {
			st.hoverHit = hit
			procInvalidateRect.Call(hwnd, 0, 0)
		}
		curID := uintptr(idcArrow)
		if hit != dlgHitNone {
			curID = idcHand
		}
		if cur, _, _ := procLoadCursorW.Call(0, curID); cur != 0 {
			procSetCursor.Call(cur)
		}
		return 0
	case wmMouseLeave:
		st.tracking = false
		if st.hoverHit != dlgHitNone {
			st.hoverHit = dlgHitNone
			procInvalidateRect.Call(hwnd, 0, 0)
		}
		return 0
	case wmLButtonDown:
		x := int32(int16(lParam & 0xffff))
		y := int32(int16((lParam >> 16) & 0xffff))
		hit := st.hitTest(x, y)
		if hit != dlgHitNone {
			st.pressedHit = hit
			procSetCapture.Call(hwnd)
			procInvalidateRect.Call(hwnd, 0, 0)
		}
		return 0
	case wmLButtonUp:
		if st.pressedHit != dlgHitNone {
			procReleaseCapture.Call()
			x := int32(int16(lParam & 0xffff))
			y := int32(int16((lParam >> 16) & 0xffff))
			upHit := st.hitTest(x, y)
			pressed := st.pressedHit
			st.pressedHit = dlgHitNone
			procInvalidateRect.Call(hwnd, 0, 0)
			if upHit == pressed {
				switch pressed {
				case dlgHitClose:
					st.finish(st.spec.cancelValue)
				case dlgHitCheckbox:
					st.checked = !st.checked
					procInvalidateRect.Call(hwnd, 0, 0)
				case dlgHitPrimary:
					st.finish(st.spec.primaryValue)
				case dlgHitSecondary:
					st.finish(st.spec.secondaryValue)
				}
			}
		}
		return 0
	case wmKeyDown:
		switch wParam {
		case vkEscape:
			if st.spec.allowCancel {
				st.finish(st.spec.cancelValue)
			}
		case vkReturn:
			if st.focusBtn == 1 && st.spec.secondaryLabel != "" {
				st.finish(st.spec.secondaryValue)
			} else {
				st.finish(st.spec.primaryValue)
			}
		case vkTab, vkLeft, vkRight:
			if st.spec.secondaryLabel != "" {
				st.focusBtn = 1 - st.focusBtn
				procInvalidateRect.Call(hwnd, 0, 0)
			}
		case vkSpace:
			if st.focusBtn == 1 && st.spec.secondaryLabel != "" {
				st.finish(st.spec.secondaryValue)
			} else {
				st.finish(st.spec.primaryValue)
			}
		}
		return 0
	case wmEraseBkgnd:
		return 1
	case wmPaint:
		var ps paintStruct
		hdc, _, _ := procBeginPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		if hdc != 0 {
			st.paint(hdc)
			procEndPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
		}
		return 0
	case wmClose, wmAppForceCloseDialog:
		if st.spec.allowCancel {
			st.finish(st.spec.cancelValue)
		} else {
			st.finish(st.spec.primaryValue)
		}
		return 0
	}

	r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return r
}

func computeDialogOrigin(ownerHwnd uintptr, dlgW, dlgH int32) (int32, int32) {
	sw, sh := getScreenSize()
	x := (int32(sw) - dlgW) / 2
	y := (int32(sh) - dlgH) / 2

	refHwnd := ownerHwnd
	if refHwnd == 0 && activeNativeApp != nil && activeNativeApp.hwnd != 0 {
		if vis, _, _ := procIsWindowVisible.Call(activeNativeApp.hwnd); vis != 0 {
			refHwnd = activeNativeApp.hwnd
		}
	}

	if refHwnd != 0 {
		var rc winRect
		if ok, _, _ := procGetWindowRect.Call(refHwnd, uintptr(unsafe.Pointer(&rc))); ok != 0 {
			rw := rc.Right - rc.Left
			rh := rc.Bottom - rc.Top
			if rw > 0 && rh > 0 {
				x = rc.Left + (rw-dlgW)/2
				y = rc.Top + (rh-dlgH)/2
			}
		}
		const monitorDefaultToNearest = 2
		hMon, _, _ := procMonitorFromWindow.Call(refHwnd, monitorDefaultToNearest)
		if hMon != 0 {
			var mi monitorInfo
			mi.CbSize = uint32(unsafe.Sizeof(mi))
			if ok, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi))); ok != 0 {
				wa := mi.RcWork
				if x < wa.Left+12 {
					x = wa.Left + 12
				}
				if y < wa.Top+12 {
					y = wa.Top + 12
				}
				if x+dlgW > wa.Right-12 {
					x = wa.Right - 12 - dlgW
				}
				if y+dlgH > wa.Bottom-12 {
					y = wa.Bottom - 12 - dlgH
				}
			}
		}
	}
	return x, y
}

// showDarkDialog 显示与 LuminaTV 风格一致的暗色自绘模态弹窗，支持复选框与主/次双按钮。
func showDarkDialog(spec darkDialogSpec) darkDialogResult {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	registerDarkDialogClass()
	if spec.iconSmall == 0 {
		spec.iconSmall = loadBrandTrayIcon()
	}

	dpi := 96
	if spec.ownerHwnd != 0 {
		dpi = windowDPI(spec.ownerHwnd)
	} else if activeNativeApp != nil && activeNativeApp.hwnd != 0 {
		dpi = windowDPI(activeNativeApp.hwnd)
	}

	st := &darkDialogState{
		spec:    spec,
		dpi:     dpi,
		checked: spec.checkboxChecked,
		result:  spec.cancelValue,
	}
	st.measureLayout()

	x, y := computeDialogOrigin(spec.ownerHwnd, st.width, st.height)
	clsPtr, _ := syscall.UTF16PtrFromString(darkDialogClassName)
	titlePtr, _ := syscall.UTF16PtrFromString(spec.title)
	exStyle := uintptr(0)
	if spec.ownerHwnd == 0 {
		exStyle = wsExTopMost | wsExToolWindow
	}

	dlgHwnd, _, _ := procCreateWindowExW.Call(
		exStyle,
		uintptr(unsafe.Pointer(clsPtr)),
		uintptr(unsafe.Pointer(titlePtr)),
		wsPopup|wsClipChildren,
		uintptr(x), uintptr(y), uintptr(st.width), uintptr(st.height),
		spec.ownerHwnd, 0, 0, 0,
	)
	if dlgHwnd == 0 {
		return darkDialogResult{Action: spec.primaryValue, Checked: st.checked}
	}

	st.hwnd = dlgHwnd
	dialogStateMu.Lock()
	dialogStates[dlgHwnd] = st
	dialogStateMu.Unlock()
	defer func() {
		dialogStateMu.Lock()
		delete(dialogStates, dlgHwnd)
		dialogStateMu.Unlock()
	}()

	if spec.activeHwndOut != nil {
		*spec.activeHwndOut = dlgHwnd
		defer func() { *spec.activeHwndOut = 0 }()
	}

	if procDwmSetWindowAttribute.Find() == nil {
		dark := uint32(1)
		procDwmSetWindowAttribute.Call(dlgHwnd, 20, uintptr(unsafe.Pointer(&dark)), 4)
		cornerRound := uint32(2) // DWMWCP_ROUND (Win11 圆角阴影)
		procDwmSetWindowAttribute.Call(dlgHwnd, 33, uintptr(unsafe.Pointer(&cornerRound)), 4)
	}
	if procDwmExtendFrameIntoClient.Find() == nil {
		m := dwmMargins{CyTopHeight: 1}
		procDwmExtendFrameIntoClient.Call(dlgHwnd, uintptr(unsafe.Pointer(&m)))
	}

	if spec.ownerHwnd != 0 {
		procEnableWindow.Call(spec.ownerHwnd, 0)
	}

	procShowWindow.Call(dlgHwnd, swShow)
	procSetForegroundWindow.Call(dlgHwnd)

	var m winMsg
	for !st.done {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			if ret == 0 {
				procPostQuitMessage.Call(m.WParam)
			}
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}

	if spec.ownerHwnd != 0 {
		procEnableWindow.Call(spec.ownerHwnd, 1)
		if st.result == spec.cancelValue && spec.allowCancel {
			procSetForegroundWindow.Call(spec.ownerHwnd)
		}
	}

	return darkDialogResult{Action: st.result, Checked: st.checked}
}

func showCloseConfirmDialog(ownerHwnd, iconSmall uintptr, activeHwndOut *uintptr) darkDialogResult {
	return showDarkDialog(darkDialogSpec{
		ownerHwnd:      ownerHwnd,
		iconSmall:      iconSmall,
		title:          "光影 · LuminaTV",
		heading:        "关闭窗口后希望如何处理？",
		body:           "选择「最小化到托盘」后，服务与局域网共享将继续在后台运行，随时可从右下角托盘图标恢复窗口。",
		checkboxLabel:  "记住我的选择，下次关闭不再询问",
		primaryLabel:   "最小化到托盘",
		primaryValue:   "tray",
		secondaryLabel: "直接退出程序",
		secondaryValue: "exit",
		cancelValue:    "cancel",
		allowCancel:    ownerHwnd != 0,
		badgeGlyph:     "!",
		activeHwndOut:  activeHwndOut,
	})
}
