import AppKit
import Darwin

final class DevPortApp: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var child: Process?
    private var commands: Pipe?
    private var output: Pipe?
    private var pendingOutput = Data()
    private var heartbeat: Timer?
    private var deadline: Timer?
    private var signalSources: [DispatchSourceSignal] = []
    private var instanceLock: Int32 = -1
    private var owned = false
    private var ready = false
    private var stopping = false
    private var restarting = false
    private var terminating = false
    private var failed = false
    private var state = "已停止"
    private var symbol = "stop.circle"
    private let arguments = Array(CommandLine.arguments.dropFirst())
    private var dataDirectory: URL {
        if let argument = arguments.first(where: { $0.hasPrefix("--data=") }) {
            return URL(fileURLWithPath: String(argument.dropFirst(7)), isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".devport", isDirectory: true)
    }
    private var logURL: URL { dataDirectory.appendingPathComponent("desktop.log") }
    private var automaticOpen: Bool { !arguments.contains("--no-open") }

    func applicationDidFinishLaunching(_ notification: Notification) {
        try? FileManager.default.createDirectory(at: dataDirectory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        instanceLock = Darwin.open(dataDirectory.appendingPathComponent("desktop.lock").path, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard instanceLock >= 0 else {
            alert("无法打开数据目录", "请检查数据目录权限，然后重新打开 DevPort。")
            NSApp.terminate(nil)
            return
        }
        if flock(instanceLock, LOCK_EX | LOCK_NB) != 0 {
            DistributedNotificationCenter.default().postNotificationName(Notification.Name("org.devport.desktop.reopen"), object: dataDirectory.path, userInfo: nil, deliverImmediately: true)
            NSApp.terminate(nil)
            return
        }
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(reopenRequested), name: Notification.Name("org.devport.desktop.reopen"), object: dataDirectory.path)
        signal(SIGPIPE, SIG_IGN)
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        for signalNumber in [SIGTERM, SIGINT] {
            signal(signalNumber, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
            source.setEventHandler { NSApp.terminate(nil) }
            source.resume()
            signalSources.append(source)
        }
        startService()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openWorkspace()
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard child != nil else { return .terminateNow }
        terminating = true
        restarting = false
        stopService()
        return .terminateLater
    }

    private func item(_ title: String, _ action: Selector?, _ key: String = "", enabled: Bool = true) -> NSMenuItem {
        let entry = NSMenuItem(title: title, action: action, keyEquivalent: key)
        entry.target = self
        entry.isEnabled = enabled
        return entry
    }

    private func update(_ title: String, _ icon: String) {
        state = title
        symbol = icon
        statusItem.button?.image = NSImage(systemSymbolName: icon, accessibilityDescription: "DevPort · \(title)")
        statusItem.button?.toolTip = "DevPort · \(title)"
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(item("DevPort · \(title)", nil, enabled: false))
        menu.addItem(.separator())
        menu.addItem(item("打开 DevPort", #selector(openWorkspace), "o", enabled: !stopping))
        if child == nil {
            menu.addItem(item("启动服务", #selector(startService), "s"))
        } else {
            menu.addItem(item(owned ? "停止服务…" : "服务由其他实例管理", #selector(stopRequested), "s", enabled: owned && !stopping))
            menu.addItem(item("重启服务…", #selector(restartRequested), "r", enabled: owned && !stopping))
        }
        menu.addItem(item("重设管理员密码…", #selector(recoverPassword), enabled: ready && !stopping))
        menu.addItem(.separator())
        menu.addItem(item("打开数据文件夹", #selector(openData)))
        menu.addItem(item("查看启动日志", #selector(openLog)))
        menu.addItem(item("关于 DevPort", #selector(about)))
        menu.addItem(.separator())
        menu.addItem(item(child != nil && owned ? "停止并退出 DevPort…" : "退出 DevPort", #selector(quitRequested), "q"))
        statusItem.menu = menu
    }

    private func log(_ message: String) {
        let manager = FileManager.default
        try? manager.createDirectory(at: dataDirectory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let descriptor = Darwin.open(logURL.path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { return }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        if let size = try? handle.seekToEnd(), size > 524288 { try? handle.truncate(atOffset: 0) }
        try? handle.write(contentsOf: Data("\(ISO8601DateFormatter().string(from: Date())) \(message)\n".utf8))
        try? handle.close()
    }

    @objc private func startService() {
        guard child == nil, let resources = Bundle.main.resourceURL else { return }
        ready = false
        owned = false
        failed = false
        stopping = false
        pendingOutput.removeAll()
        update("正在启动", "arrow.triangle.2.circlepath")
        log("Starting service")
        let process = Process()
        let input = Pipe()
        let stdout = Pipe()
        commands = input
        output = stdout
        process.executableURL = resources.appendingPathComponent("payload/bin/node")
        process.currentDirectoryURL = resources.appendingPathComponent("payload/app")
        process.arguments = [resources.appendingPathComponent("payload/app/scripts/desktop.mjs").path, "--data=\(dataDirectory.path)"] + arguments.filter { $0.hasPrefix("--port=") }
        var environment = ProcessInfo.processInfo.environment
        for key in ["NODE_OPTIONS", "NODE_PATH", "NODE_TEST_CONTEXT", "DYLD_INSERT_LIBRARIES"] { environment.removeValue(forKey: key) }
        process.environment = environment
        process.standardInput = input
        process.standardOutput = stdout
        process.standardError = FileHandle.nullDevice
        stdout.fileHandleForReading.readabilityHandler = { [weak self, weak process] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            RunLoop.main.perform(inModes: [.default, .modalPanel, .eventTracking]) {
                if self?.child === process { self?.receive(data) }
            }
        }
        process.terminationHandler = { [weak self] stoppedProcess in
            RunLoop.main.perform(inModes: [.default, .modalPanel, .eventTracking]) { self?.didStop(stoppedProcess) }
        }
        child = process
        do {
            try process.run()
            deadline = Timer.scheduledTimer(withTimeInterval: 45, repeats: false) { [weak self] _ in
                guard let self = self, !self.ready else { return }
                self.failed = true
                self.log("Service startup timed out")
                self.stopService()
                self.alert("启动超时", "请检查数据目录和安装包，然后从菜单栏重试。")
            }
        } catch {
            child = nil
            stdout.fileHandleForReading.readabilityHandler = nil
            commands = nil
            output = nil
            failed = true
            update("启动失败", "exclamationmark.triangle")
            log("Unable to launch bundled runtime")
            alert("无法启动 DevPort", "请确认安装包与芯片匹配且完整，并将 DevPort 拖入应用程序后重试。")
        }
    }

    private func receive(_ data: Data) {
        guard !data.isEmpty else { return }
        pendingOutput.append(data)
        while let boundary = pendingOutput.firstIndex(of: 10) {
            let line = String(decoding: pendingOutput[..<boundary], as: UTF8.self)
            pendingOutput.removeSubrange(...boundary)
            guard line.hasPrefix("DEVPORT_DESKTOP:"),
                  let json = String(line.dropFirst(16)).data(using: .utf8),
                  let event = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
                  let kind = event["event"] as? String else { continue }
            if kind == "ready" && !stopping {
                ready = true
                owned = event["owned"] as? Bool == true
                deadline?.invalidate()
                update(owned ? "运行中" : "已连接已有服务", "play.circle.fill")
                log(owned ? "Service ready (owned)" : "Connected to existing service (not owned)")
                if automaticOpen { openLink(event["url"] as? String) }
                heartbeat = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in self?.send("ping") }
            } else if kind == "open" && !stopping {
                openLink(event["url"] as? String)
            } else if kind == "health" && !stopping {
                let healthy = event["ok"] as? Bool == true
                update(healthy ? (owned ? "运行中" : "已连接已有服务") : "连接异常", healthy ? "play.circle.fill" : "exclamationmark.triangle")
                if !healthy && !owned { failed = true; stopService() }
            } else if kind == "error" {
                failed = true
                update("服务异常", "exclamationmark.triangle")
                log("Service reported an error")
                alert("DevPort 服务异常", event["message"] as? String ?? "请重启服务后再试。")
            }
        }
        if pendingOutput.count > 65536 { pendingOutput.removeAll() }
    }

    private func openLink(_ value: String?) {
        guard automaticOpen else { return }
        guard let value = value, let url = URL(string: value), url.scheme == "http", url.host == "127.0.0.1", url.port != nil, url.path == "/", url.user == nil, url.password == nil, url.query == nil else { return }
        if !NSWorkspace.shared.open(url) { alert("无法打开浏览器", "请在默认浏览器访问 \(url.scheme!)://127.0.0.1:\(url.port!)/，或设置默认浏览器后重试。") }
    }

    private func send(_ command: String) {
        guard let handle = commands?.fileHandleForWriting else { return }
        try? handle.write(contentsOf: Data("{\"command\":\"\(command)\"}\n".utf8))
    }

    private func stopService() {
        guard let process = child, !stopping else { return }
        stopping = true
        heartbeat?.invalidate()
        deadline?.invalidate()
        update("正在停止", "arrow.triangle.2.circlepath")
        log("Stopping launcher; only owned service will be stopped")
        send("stop")
        try? commands?.fileHandleForWriting.close()
        deadline = Timer.scheduledTimer(withTimeInterval: 20, repeats: false) { [weak self] _ in
            guard let self = self, self.child === process, process.isRunning else { return }
            self.log("Service shutdown is still pending")
            self.update("停止中，请稍候", "arrow.triangle.2.circlepath")
            process.terminate()
        }
        if let deadline = deadline { RunLoop.main.add(deadline, forMode: .modalPanel) }
    }

    private func didStop(_ process: Process) {
        guard child === process else { return }
        let expected = stopping
        heartbeat?.invalidate()
        deadline?.invalidate()
        output?.fileHandleForReading.readabilityHandler = nil
        try? commands?.fileHandleForWriting.close()
        child = nil
        commands = nil
        output = nil
        ready = false
        owned = false
        stopping = false
        log("Launcher exited with status \(process.terminationStatus)")
        update(!expected || failed ? "服务已退出" : "已停止", !expected || failed ? "exclamationmark.triangle" : "stop.circle")
        if terminating { NSApp.reply(toApplicationShouldTerminate: true) }
        else if restarting { restarting = false; startService() }
    }

    @objc private func openWorkspace() {
        if ready && !stopping { send("open") }
        else if child == nil { startService() }
    }

    @objc private func reopenRequested(_ notification: Notification) { openWorkspace() }

    @objc private func stopRequested() {
        if confirm("停止服务？", "网页和企微将暂时不可用，进行中的任务会中断。项目数据和容器不会删除。", "停止服务") { stopService() }
    }

    @objc private func restartRequested() {
        if confirm("重启服务？", "进行中的任务会中断，项目数据和容器不会删除。", "重启服务") { restarting = true; stopService() }
    }

    @objc private func recoverPassword() {
        if confirm("重设管理员密码？", "将在浏览器打开仅限本机拥有者使用的一次性链接，不删除项目或配置。", "继续") { send("recovery") }
    }

    @objc private func quitRequested() {
        if !owned || confirm("停止并退出 DevPort？", "退出后无法通过网页或企微继续开发。项目数据和容器保留。", "停止并退出") { NSApp.terminate(nil) }
    }

    @objc private func openData() { NSWorkspace.shared.open(dataDirectory) }
    @objc private func openLog() { NSWorkspace.shared.open(logURL) }
    @objc private func about() {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        alert("DevPort \(version)", "自托管 AI 开发工作空间\nApache-2.0\n\n菜单栏管理本机服务，浏览器中开发。关闭网页不会停止服务。")
    }

    private func alert(_ title: String, _ message: String) {
        guard automaticOpen else { return }
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    private func confirm(_ title: String, _ message: String, _ action: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.addButton(withTitle: action)
        alert.addButton(withTitle: "取消")
        NSApp.activate(ignoringOtherApps: true)
        return alert.runModal() == .alertFirstButtonReturn
    }
}

let application = NSApplication.shared
let delegate = DevPortApp()
application.setActivationPolicy(.accessory)
application.delegate = delegate
application.run()
