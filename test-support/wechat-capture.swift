// Integration check for a logged-in Mac. Only this process's test window is visible to the capture API.
Task { @MainActor in
    do {
        guard #available(macOS 14.4, *) else { throw DraftError("测试需要 macOS 14.4 或更新版本") }
        try initializeGraphics()
        let panel = NSWindow(contentRect: NSRect(x: 40, y: 40, width: 700, height: 480),
                             styleMask: .borderless, backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.backgroundColor = .white
        let sidebar = NSBox(frame: NSRect(x: 0, y: 0, width: 210, height: 480))
        sidebar.boxType = .custom
        sidebar.borderWidth = 0
        sidebar.fillColor = .lightGray
        panel.contentView!.addSubview(sidebar)
        let divider = NSBox(frame: NSRect(x: 210, y: 160, width: 490, height: 2))
        divider.boxType = .custom
        divider.borderWidth = 0
        divider.fillColor = .gray
        panel.contentView!.addSubview(divider)
        for (y, label) in [(430, "文件传输助手"), (80, "早上好")] {
            let field = NSTextField(labelWithString: label)
            field.textColor = .black
            field.font = NSFont.systemFont(ofSize: 20)
            field.frame = NSRect(x: 236, y: y, width: 220, height: 30)
            panel.contentView!.addSubview(field)
        }
        panel.orderFrontRegardless()
        defer { panel.close() }
        for _ in 0..<3 {
            try await Task.sleep(for: .milliseconds(200))
            let content = try await SCShareableContent.currentProcess
            guard let target = content.windows.first(where: { Int($0.windowID) == panel.windowNumber })
            else { throw DraftError("无法找到本进程的测试窗口") }
            let (_, text) = try await checkedEditor(target, recipient: "文件传输助手")
            guard text == "早上好" else { throw DraftError("未识别出样例输入区") }
            print("verified")
        }
    } catch {
        FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
        exit(1)
    }
    exit(0)
}
RunLoop.main.run()
