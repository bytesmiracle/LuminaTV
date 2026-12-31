import Cocoa
import WebKit
import Foundation
import Darwin

// ============================================================================
// 光影 · LuminaTV 原生 macOS 客户端
// - 原生 NSWindow + WKWebView（支持全屏视频、自动记忆窗口大小/位置、原生菜单栏与快捷键）
// - 常驻 macOS 顶部状态栏托盘图标（随时唤起窗口、复制局域网地址、开关开机自启、切换关窗行为、检查更新、彻底退出）
// - 正常 Dock 图标（点击 Dock 随时恢复窗口，完全符合 macOS 使用习惯）
// - 内置 Node 22 + Next.js standalone 服务生命周期管理（自动读取系统代理、加载 .env、零孤儿进程）
// ============================================================================

let APP_NAME = "光影 · LuminaTV"
let BUNDLE_ID = "com.luminatv.app"
let UPDATE_REPO = "bytesmiracle/LuminaTV"
let LAUNCH_AGENT_LABEL = "com.luminatv.app.autostart"

enum CloseAction: String {
    case ask = "ask"
    case tray = "tray"
    case exit = "exit"
}

class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow?
    var webView: WKWebView?
    var loadingOverlay: NSView?
    var loadingLabel: NSTextField?
    var statusItem: NSStatusItem?

    var nodeProcess: Process?
    var serverPort: Int = 2026
    var isQuitting = false
    var isHeadlessLaunch = false
    var serverReady = false

    // 菜单项引用（动态更新勾选状态与地址）
    var lanToggleItem: NSMenuItem?
    var autoStartItem: NSMenuItem?
    var localAddrItem: NSMenuItem?
    var lanAddrItem: NSMenuItem?
    var closeAskItem: NSMenuItem?
    var closeTrayItem: NSMenuItem?
    var closeExitItem: NSMenuItem?
    var titlebarLanButton: NSButton?
    var titlebarLanDot: NSView?
    var titlebarLanCopiedTimer: Timer?

    let defaults = UserDefaults.standard
    let appSupportDir: URL = {
        let fm = FileManager.default
        let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = base.appendingPathComponent("LuminaTV", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    var lanEnabled: Bool {
        get { defaults.object(forKey: "lanEnabled") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "lanEnabled") }
    }

    var closeAction: CloseAction {
        get {
            if let raw = defaults.string(forKey: "closeAction"), let v = CloseAction(rawValue: raw) {
                return v
            }
            return .ask
        }
        set { defaults.set(newValue.rawValue, forKey: "closeAction") }
    }

    // MARK: - 生命周期

    func applicationDidFinishLaunching(_ notification: Notification) {
        // 单实例保护：若已有实例在运行，直接激活它并退出
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: BUNDLE_ID)
            .filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
        if let existing = others.first {
            existing.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
            NSApp.terminate(nil)
            return
        }

        isHeadlessLaunch = CommandLine.arguments.contains("--headless")

        setupMainMenu()
        setupStatusBar()
        setupWindow()

        if !isHeadlessLaunch {
            showMainWindow()
        }

        // 后台启动内置 Node 服务并等待就绪
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.startServerAndLoad()
        }

        // 静默检查新版本（延迟 6 秒，不打扰启动）
        if !isHeadlessLaunch {
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 6) { [weak self] in
                self?.checkUpdate(interactive: false)
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showMainWindow()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        isQuitting = true
        saveWindowFrame()
        stopServer()
    }

    // MARK: - 主菜单栏（支持 ⌘C/⌘V/⌘A/⌘R/⌘W/⌘Q）

    func setupMainMenu() {
        let mainMenu = NSMenu()

        // 应用菜单
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: APP_NAME)
        appMenu.addItem(withTitle: "关于 \(APP_NAME)", action: #selector(showAbout), keyEquivalent: "")
        appMenu.addItem(withTitle: "检查更新…", action: #selector(menuCheckUpdate), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "打开配置目录…", action: #selector(openConfigFolder), keyEquivalent: ",")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 \(APP_NAME)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "显示全部", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 \(APP_NAME)", action: #selector(quitApp), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // 编辑菜单（WKWebView 复制粘贴全选撤销必需）
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        // 视图菜单
        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "视图")
        viewMenu.addItem(withTitle: "刷新页面", action: #selector(reloadWebView), keyEquivalent: "r")
        viewMenu.addItem(withTitle: "返回首页", action: #selector(goHome), keyEquivalent: "0")
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "进入/退出全屏", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f").keyEquivalentModifierMask = [.command, .control]
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        // 窗口菜单
        let winMenuItem = NSMenuItem()
        let winMenu = NSMenu(title: "窗口")
        winMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        winMenuItem.submenu = winMenu
        mainMenu.addItem(winMenuItem)

        NSApp.mainMenu = mainMenu
    }

    // MARK: - 顶部状态栏托盘图标（清晰可见，随时操控）

    func makeStatusBarIcon() -> NSImage {
        let size = NSSize(width: 18, height: 18)
        let img = NSImage(size: size, flipped: false) { rect in
            NSColor.black.setStroke()
            NSColor.black.setFill()

            // 外圆光圈
            let ring = NSBezierPath(ovalIn: NSRect(x: 1.5, y: 1.5, width: 15, height: 15))
            ring.lineWidth = 1.6
            ring.stroke()

            // 居中播放三角
            let tri = NSBezierPath()
            tri.move(to: NSPoint(x: 7.2, y: 5.2))
            tri.line(to: NSPoint(x: 13.4, y: 9.0))
            tri.line(to: NSPoint(x: 7.2, y: 12.8))
            tri.close()
            tri.fill()
            return true
        }
        img.isTemplate = true // 自动适配浅色/深色 macOS 顶栏
        return img
    }

    func setupStatusBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = item.button {
            btn.image = makeStatusBarIcon()
            btn.toolTip = "\(APP_NAME) — 点击打开菜单"
        }

        let menu = NSMenu()

        let openItem = NSMenuItem(title: "打开 \(APP_NAME)", action: #selector(showMainWindow), keyEquivalent: "")
        openItem.target = self
        menu.addItem(openItem)

        let reloadItem = NSMenuItem(title: "刷新页面", action: #selector(reloadWebView), keyEquivalent: "")
        reloadItem.target = self
        menu.addItem(reloadItem)

        menu.addItem(.separator())

        let localItem = NSMenuItem(title: "本机地址：http://localhost:\(serverPort)（点击复制）", action: #selector(copyLocalAddr), keyEquivalent: "")
        localItem.target = self
        self.localAddrItem = localItem
        menu.addItem(localItem)

        let lanItem = NSMenuItem(title: "局域网地址：检测中…", action: #selector(copyLanAddr), keyEquivalent: "")
        lanItem.target = self
        self.lanAddrItem = lanItem
        menu.addItem(lanItem)

        let lanToggle = NSMenuItem(title: "允许局域网设备访问（手机/平板/电视）", action: #selector(toggleLanAccess), keyEquivalent: "")
        lanToggle.target = self
        self.lanToggleItem = lanToggle
        menu.addItem(lanToggle)

        menu.addItem(.separator())

        let autoStart = NSMenuItem(title: "开机自动后台启动", action: #selector(toggleAutoStart), keyEquivalent: "")
        autoStart.target = self
        self.autoStartItem = autoStart
        menu.addItem(autoStart)

        // 关闭窗口行为子菜单
        let closeSubMenuItem = NSMenuItem(title: "关闭主窗口时", action: nil, keyEquivalent: "")
        let closeSub = NSMenu()
        let askItem = NSMenuItem(title: "每次询问", action: #selector(setCloseAsk), keyEquivalent: "")
        askItem.target = self
        let trayItem = NSMenuItem(title: "最小化到顶部菜单栏（后台运行）", action: #selector(setCloseTray), keyEquivalent: "")
        trayItem.target = self
        let exitItem = NSMenuItem(title: "直接退出并停止服务", action: #selector(setCloseExit), keyEquivalent: "")
        exitItem.target = self
        self.closeAskItem = askItem
        self.closeTrayItem = trayItem
        self.closeExitItem = exitItem
        closeSub.addItem(askItem)
        closeSub.addItem(trayItem)
        closeSub.addItem(exitItem)
        closeSubMenuItem.submenu = closeSub
        menu.addItem(closeSubMenuItem)

        let cfgItem = NSMenuItem(title: "打开配置文件夹 (.env / 日志)", action: #selector(openConfigFolder), keyEquivalent: "")
        cfgItem.target = self
        menu.addItem(cfgItem)

        let updItem = NSMenuItem(title: "检查新版本…", action: #selector(menuCheckUpdate), keyEquivalent: "")
        updItem.target = self
        menu.addItem(updItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "退出 \(APP_NAME)", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        item.menu = menu
        self.statusItem = item
        refreshMenuStates()
    }

    func refreshMenuStates() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.localAddrItem?.title = "本机访问：http://localhost:\(self.serverPort)（点击复制）"
            if self.lanEnabled {
                if let ip = self.getLocalLANIP() {
                    self.lanAddrItem?.title = "局域网访问：http://\(ip):\(self.serverPort)（点击复制）"
                    self.lanAddrItem?.isEnabled = true
                } else {
                    self.lanAddrItem?.title = "局域网访问：未检测到局域网 IP"
                    self.lanAddrItem?.isEnabled = false
                }
            } else {
                self.lanAddrItem?.title = "局域网访问：已关闭（仅本机可访问）"
                self.lanAddrItem?.isEnabled = false
            }
            self.lanToggleItem?.state = self.lanEnabled ? .on : .off
            self.autoStartItem?.state = self.isAutoStartEnabled() ? .on : .off
            self.closeAskItem?.state = self.closeAction == .ask ? .on : .off
            self.closeTrayItem?.state = self.closeAction == .tray ? .on : .off
            self.closeExitItem?.state = self.closeAction == .exit ? .on : .off
            self.updateTitlebarLanBadge()
        }
    }

    func updateTitlebarLanBadge(copiedOverride: String? = nil) {
        guard let btn = self.titlebarLanButton, let dot = self.titlebarLanDot else { return }
        if let copied = copiedOverride {
            dot.layer?.backgroundColor = NSColor(calibratedRed: 0.13, green: 0.77, blue: 0.37, alpha: 1.0).cgColor
            btn.title = "已复制：\(copied)"
            btn.sizeToFit()
            return
        }
        if self.lanEnabled {
            if let ip = self.getLocalLANIP() {
                dot.layer?.backgroundColor = NSColor(calibratedRed: 0.13, green: 0.77, blue: 0.37, alpha: 1.0).cgColor
                btn.title = "局域网共享已开启 · 局域网用户可通过 http://\(ip):\(self.serverPort) 访问（点击复制）"
                btn.isEnabled = true
            } else {
                dot.layer?.backgroundColor = NSColor(calibratedRed: 0.96, green: 0.62, blue: 0.04, alpha: 1.0).cgColor
                btn.title = "局域网共享已开启 · 未检测到局域网 IP"
                btn.isEnabled = false
            }
        } else {
            dot.layer?.backgroundColor = NSColor(calibratedWhite: 0.50, alpha: 1.0).cgColor
            btn.title = "局域网共享已关闭（仅本机访问）"
            btn.isEnabled = false
        }
        btn.sizeToFit()
    }

    @objc func copyLanAddrFromTitlebar() {
        guard lanEnabled, let ip = getLocalLANIP() else { return }
        let url = "http://\(ip):\(serverPort)"
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(url, forType: .string)
        updateTitlebarLanBadge(copiedOverride: url)
        titlebarLanCopiedTimer?.invalidate()
        titlebarLanCopiedTimer = Timer.scheduledTimer(withTimeInterval: 1.8, repeats: false) { [weak self] _ in
            self?.updateTitlebarLanBadge()
        }
    }

    // MARK: - 原生主窗口 + WKWebView

    func defaultWindowFrame() -> NSRect {
        let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let w = min(1440, max(1080, floor(screenFrame.width * 0.85)))
        let h = min(900, max(700, floor(screenFrame.height * 0.85)))
        let x = screenFrame.origin.x + floor((screenFrame.width - w) / 2)
        let y = screenFrame.origin.y + floor((screenFrame.height - h) / 2)
        return NSRect(x: x, y: y, width: w, height: h)
    }

    func loadSavedWindowFrame() -> NSRect {
        if let str = defaults.string(forKey: "windowFrame") {
            let rect = NSRectFromString(str)
            if rect.width >= 800 && rect.height >= 540 {
                // 确保在当前任一可见显示器范围内（防止外接屏拔掉后窗口飞出屏幕外）
                for screen in NSScreen.screens {
                    if screen.visibleFrame.intersects(rect) {
                        return rect
                    }
                }
            }
        }
        return defaultWindowFrame()
    }

    func saveWindowFrame() {
        guard let win = window else { return }
        defaults.set(NSStringFromRect(win.frame), forKey: "windowFrame")
    }

    func setupWindow() {
        let frame = loadSavedWindowFrame()
        let win = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        let appVer = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "1.2.13"
        win.title = "\(APP_NAME)  v\(appVer)"
        win.minSize = NSSize(width: 900, height: 600)
        win.isReleasedWhenClosed = false
        win.backgroundColor = NSColor(calibratedRed: 0.055, green: 0.055, blue: 0.070, alpha: 1.0)
        win.delegate = self

        // 标题栏右侧嵌入局域网共享地址胶囊（与 Windows 标题栏对齐，点击即可一键复制）
        let acc = NSTitlebarAccessoryViewController()
        acc.layoutAttribute = .trailing
        let container = NSView(frame: NSRect(x: 0, y: 0, width: 420, height: 24))
        container.translatesAutoresizingMaskIntoConstraints = false

        let pill = NSView()
        pill.translatesAutoresizingMaskIntoConstraints = false
        pill.wantsLayer = true
        pill.layer?.cornerRadius = 6
        pill.layer?.backgroundColor = NSColor(calibratedRed: 0.11, green: 0.12, blue: 0.16, alpha: 0.92).cgColor
        pill.layer?.borderWidth = 1
        pill.layer?.borderColor = NSColor(calibratedWhite: 1.0, alpha: 0.12).cgColor

        let dot = NSView()
        dot.translatesAutoresizingMaskIntoConstraints = false
        dot.wantsLayer = true
        dot.layer?.cornerRadius = 3.5
        dot.layer?.backgroundColor = NSColor(calibratedRed: 0.13, green: 0.77, blue: 0.37, alpha: 1.0).cgColor

        let lanBtn = NSButton(title: "局域网地址检测中…", target: self, action: #selector(copyLanAddrFromTitlebar))
        lanBtn.translatesAutoresizingMaskIntoConstraints = false
        lanBtn.isBordered = false
        lanBtn.font = NSFont.systemFont(ofSize: 11.5, weight: .regular)
        lanBtn.contentTintColor = NSColor(calibratedWhite: 0.85, alpha: 1.0)
        lanBtn.toolTip = "点击复制局域网访问地址，同 Wi-Fi 下手机/平板/电视浏览器打开即可观看"

        pill.addSubview(dot)
        pill.addSubview(lanBtn)
        container.addSubview(pill)

        NSLayoutConstraint.activate([
            pill.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 4),
            pill.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -10),
            pill.centerYAnchor.constraint(equalTo: container.centerYAnchor),
            pill.heightAnchor.constraint(equalToConstant: 21),

            dot.leadingAnchor.constraint(equalTo: pill.leadingAnchor, constant: 8),
            dot.centerYAnchor.constraint(equalTo: pill.centerYAnchor),
            dot.widthAnchor.constraint(equalToConstant: 7),
            dot.heightAnchor.constraint(equalToConstant: 7),

            lanBtn.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 6),
            lanBtn.trailingAnchor.constraint(equalTo: pill.trailingAnchor, constant: -8),
            lanBtn.centerYAnchor.constraint(equalTo: pill.centerYAnchor),
        ])

        acc.view = container
        win.addTitlebarAccessoryViewController(acc)
        self.titlebarLanButton = lanBtn
        self.titlebarLanDot = dot
        self.updateTitlebarLanBadge()

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let prefs = WKPreferences()
        if #available(macOS 12.3, *) {
            prefs.isElementFullscreenEnabled = true
        }
        config.preferences = prefs

        let wv = WKWebView(frame: win.contentView!.bounds, configuration: config)
        wv.autoresizingMask = [.width, .height]
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.allowsBackForwardNavigationGestures = true
        wv.setValue(false, forKey: "drawsBackground")

        win.contentView?.addSubview(wv)

        // 启动过渡遮罩
        let overlay = NSView(frame: win.contentView!.bounds)
        overlay.autoresizingMask = [.width, .height]
        overlay.wantsLayer = true
        overlay.layer?.backgroundColor = NSColor(calibratedRed: 0.055, green: 0.055, blue: 0.070, alpha: 1.0).cgColor

        let spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .regular
        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.startAnimation(nil)

        let label = NSTextField(labelWithString: "正在启动 光影 · LuminaTV 影院引擎…")
        label.textColor = NSColor(calibratedWhite: 0.85, alpha: 1.0)
        label.font = NSFont.systemFont(ofSize: 15, weight: .medium)
        label.translatesAutoresizingMaskIntoConstraints = false

        overlay.addSubview(spinner)
        overlay.addSubview(label)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: overlay.centerYAnchor, constant: -16),
            label.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            label.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 14),
        ])

        win.contentView?.addSubview(overlay)

        self.window = win
        self.webView = wv
        self.loadingOverlay = overlay
        self.loadingLabel = label
    }

    @objc func showMainWindow() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let win = self.window else { return }
            NSApp.activate(ignoringOtherApps: true)
            if win.isMiniaturized {
                win.deminiaturize(nil)
            }
            win.makeKeyAndOrderFront(nil)
            if self.serverReady && self.webView?.url == nil {
                self.loadHomePage()
            }
        }
    }

    func loadHomePage() {
        let url = URL(string: "http://127.0.0.1:\(serverPort)/")!
        webView?.load(URLRequest(url: url))
    }

    // MARK: - NSWindowDelegate（窗口记忆 & 关闭行为询问）

    func windowDidResize(_ notification: Notification) { saveWindowFrame() }
    func windowDidMove(_ notification: Notification) { saveWindowFrame() }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if isQuitting { return true }
        saveWindowFrame()

        switch closeAction {
        case .tray:
            sender.orderOut(nil)
            return false
        case .exit:
            NSApp.terminate(nil)
            return false
        case .ask:
            let alert = NSAlert()
            alert.messageText = "关闭 \(APP_NAME) 主窗口"
            alert.informativeText = "选择「最小化到顶栏」后，顶部菜单栏仍会保留光影图标，后台服务持续运行，手机/电视可随时通过局域网观看。"
            alert.alertStyle = .informational
            alert.addButton(withTitle: "最小化到顶栏")
            alert.addButton(withTitle: "直接退出")
            alert.addButton(withTitle: "取消")
            alert.showsSuppressionButton = true
            alert.suppressionButton?.title = "记住我的选择（可在顶部菜单栏图标随时修改）"

            let resp = alert.runModal()
            let remember = (alert.suppressionButton?.state == .on)

            if resp == .alertFirstButtonReturn {
                if remember {
                    closeAction = .tray
                    refreshMenuStates()
                }
                sender.orderOut(nil)
                return false
            } else if resp == .alertSecondButtonReturn {
                if remember {
                    closeAction = .exit
                    refreshMenuStates()
                }
                NSApp.terminate(nil)
                return false
            }
            return false
        }
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loadingOverlay?.isHidden = true
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url,
           navigationAction.targetFrame == nil {
            if url.host == "127.0.0.1" || url.host == "localhost" {
                webView.load(URLRequest(url: url))
            } else {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if url.host == "127.0.0.1" || url.host == "localhost" {
                webView.load(URLRequest(url: url))
            } else {
                NSWorkspace.shared.open(url)
            }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = APP_NAME
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.runModal()
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = APP_NAME
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    // MARK: - 内置 Node 22 + Next.js Standalone 服务管理

    func prepareUserEnvFile(bundleAppDir: URL) -> URL {
        let userEnv = appSupportDir.appendingPathComponent(".env")
        let fm = FileManager.default
        if !fm.fileExists(atPath: userEnv.path) {
            let bundleEnv = bundleAppDir.appendingPathComponent(".env")
            if fm.fileExists(atPath: bundleEnv.path) {
                try? fm.copyItem(at: bundleEnv, to: userEnv)
            }
        }
        return userEnv
    }

    func parseDotEnv(at url: URL) -> [String: String] {
        var result: [String: String] = [:]
        guard let content = try? String(contentsOf: url, encoding: .utf8) else { return result }
        for raw in content.components(separatedBy: .newlines) {
            var line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            if line.hasPrefix("export ") {
                line = String(line.dropFirst(7)).trimmingCharacters(in: .whitespaces)
            }
            guard let eq = line.firstIndex(of: "=") else { continue }
            let k = String(line[..<eq]).trimmingCharacters(in: .whitespaces)
            var v = String(line[line.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
            if v.count >= 2 && ((v.hasPrefix("\"") && v.hasSuffix("\"")) || (v.hasPrefix("'") && v.hasSuffix("'"))) {
                v = String(v.dropFirst().dropLast())
            }
            if !k.isEmpty { result[k] = v }
        }
        return result
    }

    func detectSystemProxy() -> String? {
        guard let dict = CFNetworkCopySystemProxySettings()?.takeRetainedValue() as? [String: Any] else {
            return nil
        }
        if let enabled = dict[kCFNetworkProxiesHTTPEnable as String] as? Int, enabled == 1,
           let host = dict[kCFNetworkProxiesHTTPProxy as String] as? String, !host.isEmpty {
            let port = dict[kCFNetworkProxiesHTTPPort as String] as? Int ?? 0
            return port > 0 ? "http://\(host):\(port)" : "http://\(host)"
        }
        if let enabled = dict[kCFNetworkProxiesHTTPSEnable as String] as? Int, enabled == 1,
           let host = dict[kCFNetworkProxiesHTTPSProxy as String] as? String, !host.isEmpty {
            let port = dict[kCFNetworkProxiesHTTPSPort as String] as? Int ?? 0
            return port > 0 ? "http://\(host):\(port)" : "http://\(host)"
        }
        return nil
    }

    func isPortFree(_ port: Int) -> Bool {
        let sock = socket(AF_INET, SOCK_STREAM, 0)
        if sock < 0 { return false }
        defer { close(sock) }
        var opt: Int32 = 1
        setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &opt, socklen_t(MemoryLayout<Int32>.size))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(port).bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        let res = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return res == 0
    }

    func pickPort(preferred: Int = 2026) -> Int {
        for p in preferred...2045 {
            if isPortFree(p) { return p }
        }
        return preferred
    }

    func startServerAndLoad() {
        guard let resURL = Bundle.main.resourceURL else {
            showStartupError("找不到应用资源目录，请重新安装 \(APP_NAME)。")
            return
        }
        let nodeBin = resURL.appendingPathComponent("runtime/node")
        let appDir = resURL.appendingPathComponent("app")
        let serverJs = appDir.appendingPathComponent("server.js")

        let fm = FileManager.default
        guard fm.fileExists(atPath: nodeBin.path), fm.fileExists(atPath: serverJs.path) else {
            showStartupError("应用包不完整（缺少内置 Node 或 server.js），请重新安装。")
            return
        }

        let userEnvURL = prepareUserEnvFile(bundleAppDir: appDir)
        let dotEnv = parseDotEnv(at: userEnvURL)
        let preferredPort = Int(dotEnv["PORT"] ?? "") ?? 2026
        let port = pickPort(preferred: preferredPort)
        self.serverPort = port

        var env = ProcessInfo.processInfo.environment
        for k in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy", "NODE_USE_ENV_PROXY"] {
            env.removeValue(forKey: k)
        }
        for (k, v) in dotEnv {
            env[k] = v
        }
        env["NODE_ENV"] = "production"
        env["PORT"] = String(port)
        env["HOSTNAME"] = lanEnabled ? "0.0.0.0" : "127.0.0.1"
        env["LUMINA_ENV_FILE"] = userEnvURL.path
        env["NODE_USE_ENV_PROXY"] = "1"
        if let proxy = detectSystemProxy() {
            env["HTTP_PROXY"] = proxy
            env["HTTPS_PROXY"] = proxy
            env["NO_PROXY"] = "localhost,127.0.0.1"
        } else {
            env["NO_PROXY"] = "*"
        }

        let logURL = appSupportDir.appendingPathComponent("server.log")
        fm.createFile(atPath: logURL.path, contents: nil)
        let logHandle = try? FileHandle(forWritingTo: logURL)
        logHandle?.truncateFile(atOffset: 0)

        let proc = Process()
        proc.executableURL = nodeBin
        proc.arguments = [serverJs.path]
        proc.currentDirectoryURL = appDir
        proc.environment = env
        if let lh = logHandle {
            proc.standardOutput = lh
            proc.standardError = lh
        }

        do {
            try proc.run()
            self.nodeProcess = proc
        } catch {
            showStartupError("启动内置服务失败：\(error.localizedDescription)")
            return
        }

        // 等待 /api/status 就绪（走直连，不走系统代理）
        let cfg = URLSessionConfiguration.ephemeral
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = 2
        let session = URLSession(configuration: cfg)
        let statusURL = URL(string: "http://127.0.0.1:\(port)/api/status")!

        let deadline = Date().addingTimeInterval(35)
        var ready = false
        while Date() < deadline {
            if !proc.isRunning { break }
            let sem = DispatchSemaphore(value: 0)
            var ok = false
            session.dataTask(with: statusURL) { _, resp, _ in
                if let http = resp as? HTTPURLResponse, http.statusCode == 200 { ok = true }
                sem.signal()
            }.resume()
            _ = sem.wait(timeout: .now() + 2)
            if ok { ready = true; break }
            Thread.sleep(forTimeInterval: 0.35)
        }

        if !ready {
            showStartupError("内置服务启动超时，请点击顶部菜单栏「打开配置文件夹」查看 server.log。")
            return
        }

        self.serverReady = true
        self.refreshMenuStates()
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if !self.isHeadlessLaunch {
                self.loadHomePage()
            }
        }
    }

    func stopServer() {
        guard let proc = nodeProcess, proc.isRunning else { return }
        proc.terminate()
        let deadline = Date().addingTimeInterval(2.5)
        while proc.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.1)
        }
        if proc.isRunning {
            kill(proc.processIdentifier, SIGKILL)
        }
        nodeProcess = nil
        serverReady = false
    }

    func showStartupError(_ msg: String) {
        DispatchQueue.main.async { [weak self] in
            self?.loadingLabel?.stringValue = msg
            let alert = NSAlert()
            alert.messageText = "\(APP_NAME) 启动失败"
            alert.informativeText = msg
            alert.alertStyle = .critical
            alert.addButton(withTitle: "打开日志目录")
            alert.addButton(withTitle: "关闭")
            if alert.runModal() == .alertFirstButtonReturn {
                self?.openConfigFolder()
            }
        }
    }

    // MARK: - 菜单栏动作

    @objc func reloadWebView() { webView?.reload() }
    @objc func goHome() { if serverReady { loadHomePage() } }

    @objc func copyLocalAddr() {
        let addr = "http://localhost:\(serverPort)"
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(addr, forType: .string)
    }

    @objc func copyLanAddr() {
        guard let ip = getLocalLANIP() else { return }
        let addr = "http://\(ip):\(serverPort)"
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(addr, forType: .string)
    }

    @objc func toggleLanAccess() {
        lanEnabled = !lanEnabled
        refreshMenuStates()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.stopServer()
            self?.startServerAndLoad()
        }
    }

    @objc func setCloseAsk() { closeAction = .ask; refreshMenuStates() }
    @objc func setCloseTray() { closeAction = .tray; refreshMenuStates() }
    @objc func setCloseExit() { closeAction = .exit; refreshMenuStates() }

    @objc func openConfigFolder() {
        NSWorkspace.shared.open(appSupportDir)
    }

    @objc func showAbout() {
        let ver = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        let alert = NSAlert()
        alert.messageText = "\(APP_NAME) v\(ver)"
        alert.informativeText = "沉浸式聚合影视与全球电视直播平台。\n\n默认端口：\(serverPort)\n配置目录：~/Library/Application Support/LuminaTV/\n\n基于开源项目 LibreTV (AGPL-3.0) 二次定制。"
        alert.addButton(withTitle: "好")
        alert.addButton(withTitle: "访问 GitHub")
        if alert.runModal() == .alertSecondButtonReturn {
            if let u = URL(string: "https://github.com/\(UPDATE_REPO)") {
                NSWorkspace.shared.open(u)
            }
        }
    }

    @objc func quitApp() {
        isQuitting = true
        NSApp.terminate(nil)
    }

    // MARK: - 开机自启（LaunchAgents，免密码）

    var launchAgentURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents/\(LAUNCH_AGENT_LABEL).plist")
    }

    func isAutoStartEnabled() -> Bool {
        FileManager.default.fileExists(atPath: launchAgentURL.path)
    }

    @objc func toggleAutoStart() {
        let fm = FileManager.default
        if isAutoStartEnabled() {
            try? fm.removeItem(at: launchAgentURL)
        } else {
            let dir = launchAgentURL.deletingLastPathComponent()
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            let exe = Bundle.main.executablePath ?? "/Applications/LuminaTV.app/Contents/MacOS/LuminaTV"
            let plist = """
            <?xml version="1.0" encoding="UTF-8"?>
            <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
            <plist version="1.0">
            <dict>
              <key>Label</key>
              <string>\(LAUNCH_AGENT_LABEL)</string>
              <key>ProgramArguments</key>
              <array>
                <string>\(exe)</string>
                <string>--headless</string>
              </array>
              <key>RunAtLoad</key>
              <true/>
              <key>KeepAlive</key>
              <false/>
            </dict>
            </plist>
            """
            try? plist.write(to: launchAgentURL, atomically: true, encoding: .utf8)
        }
        refreshMenuStates()
    }

    // MARK: - 检查 GitHub 新版本

    @objc func menuCheckUpdate() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            self?.checkUpdate(interactive: true)
        }
    }

    func checkUpdate(interactive: Bool) {
        guard let url = URL(string: "https://api.github.com/repos/\(UPDATE_REPO)/releases/latest") else { return }
        var req = URLRequest(url: url, timeoutInterval: 10)
        req.setValue("LuminaTV-macOS", forHTTPHeaderField: "User-Agent")
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            guard let data = data,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let tag = json["tag_name"] as? String else {
                if interactive {
                    DispatchQueue.main.async {
                        let a = NSAlert()
                        a.messageText = "检查更新失败"
                        a.informativeText = "无法连接 GitHub，请检查网络或代理设置后重试。"
                        a.runModal()
                    }
                }
                return
            }
            let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"
            let latest = tag.hasPrefix("v") ? String(tag.dropFirst()) : tag
            let htmlUrl = (json["html_url"] as? String) ?? "https://github.com/\(UPDATE_REPO)/releases/latest"

            if latest.compare(current, options: .numeric) == .orderedDescending {
                DispatchQueue.main.async {
                    let a = NSAlert()
                    a.messageText = "发现新版本 \(tag)"
                    a.informativeText = "当前版本：v\(current)\n最新版本：\(tag)\n\n推荐直接在页面顶部点击「新版本 \(tag) · 点击更新」进行一键应用内自动更新（无需重新触发安全验证）；也可前往 GitHub 下载页面。"
                    a.addButton(withTitle: "在应用内查看更新")
                    a.addButton(withTitle: "前往 GitHub 下载")
                    a.addButton(withTitle: "稍后")
                    let resp = a.runModal()
                    if resp == .alertFirstButtonReturn {
                        self.showMainWindow()
                        self.webView?.evaluateJavaScript("window.location.href='/'", completionHandler: nil)
                    } else if resp == .alertSecondButtonReturn, let u = URL(string: htmlUrl) {
                        NSWorkspace.shared.open(u)
                    }
                }
            } else if interactive {
                DispatchQueue.main.async {
                    let a = NSAlert()
                    a.messageText = "已是最新版本"
                    a.informativeText = "当前版本 v\(current) 已是最新。"
                    a.runModal()
                }
            }
        }.resume()
    }

    // MARK: - 获取本机局域网 IP

    func getLocalLANIP() -> String? {
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
        defer { freeifaddrs(ifaddr) }
        var bestIP: String?
        var bestScore = -1
        var ptr: UnsafeMutablePointer<ifaddrs>? = first
        while let cur = ptr {
            let flags = Int32(cur.pointee.ifa_flags)
            let isUp = (flags & IFF_UP) != 0 && (flags & IFF_RUNNING) != 0 && (flags & IFF_LOOPBACK) == 0
            if isUp, cur.pointee.ifa_addr.pointee.sa_family == UInt8(AF_INET) {
                var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(cur.pointee.ifa_addr, socklen_t(cur.pointee.ifa_addr.pointee.sa_len),
                               &hostname, socklen_t(hostname.count), nil, 0, NI_NUMERICHOST) == 0 {
                    let ip = String(cString: hostname)
                    let name = String(cString: cur.pointee.ifa_name).lowercased()
                    let octets = ip.split(separator: ".").compactMap { Int($0) }
                    if octets.count == 4 {
                        let a = octets[0], b = octets[1]
                        let isApipa = (a == 169 && b == 254)
                        let isCgnat = (a == 100 && b >= 64 && b <= 127)
                        let isVirtual = name.hasPrefix("utun") || name.hasPrefix("tun") || name.hasPrefix("tap")
                            || name.hasPrefix("awdl") || name.hasPrefix("llw") || name.hasPrefix("bridge")
                            || name.hasPrefix("vmnet") || name.hasPrefix("wg") || name.contains("tailscale")
                            || name.contains("anpi")
                        if !isApipa && !isCgnat && !isVirtual {
                            var subnetScore = -1
                            if a == 192 && b == 168 { subnetScore = 300 }
                            else if a == 10 { subnetScore = 200 }
                            else if a == 172 && b >= 16 && b <= 31 { subnetScore = 150 }
                            if subnetScore >= 0 {
                                let ifaceScore = (name == "en0" || name == "en1") ? 1200 : (name.hasPrefix("en") ? 1100 : 0)
                                let total = ifaceScore + subnetScore
                                if total > bestScore {
                                    bestScore = total
                                    bestIP = ip
                                }
                            }
                        }
                    }
                }
            }
            ptr = cur.pointee.ifa_next
        }
        return bestIP
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
