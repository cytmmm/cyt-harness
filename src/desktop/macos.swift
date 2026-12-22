import AppKit
import ApplicationServices
import CryptoKit

typealias Object = [String: Any]
let workspace = NSWorkspace.shared

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func finish(_ result: Object) -> Never {
    do {
        let data = try JSONSerialization.data(withJSONObject: result)
        FileHandle.standardOutput.write(data)
        exit(0)
    } catch { fail(error.localizedDescription) }
}

func describe(_ app: NSRunningApplication) -> Object {
    ["app": app.bundleIdentifier ?? "", "name": app.localizedName ?? "", "active": app.isActive]
}

func attribute(_ element: AXUIElement, _ key: String) -> AnyObject? {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, key as CFString, &value)
    if status == .cannotComplete { fail("应用没有响应，请稍后重新查看") }
    return status == .success ? value : nil
}

func string(_ element: AXUIElement, _ key: String) -> String {
    attribute(element, key) as? String ?? ""
}

func snapshot(_ app: NSRunningApplication, input: [String: String]) -> Never {
    guard AXIsProcessTrusted() else {
        fail("缺少辅助功能权限。请在系统设置 → 隐私与安全性 → 辅助功能中允许启动 CYT 的终端，然后重新启动。")
    }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    guard let windows = attribute(root, "AXWindows") as? [AXUIElement], let window = windows.first else {
        fail("没有可访问的窗口，请先打开应用窗口")
    }
    let title = string(window, "AXTitle")
    let windowID = string(window, "AXIdentifier")
    let action = input["action"]!
    var controls: [Object] = []
    var queue: [(AXUIElement, String)] = [(window, "0")]
    var seen = Set<AXUIElement>()
    var index = 0
    while index < queue.count {
        let (element, path) = queue[index]
        index += 1
        if !seen.insert(element).inserted { continue }
        let role = string(element, "AXRole")
        let subrole = string(element, "AXSubrole")
        if subrole == "AXSecureTextField" || role == "AXSecureTextField" { continue }
        let children = attribute(element, "AXChildren") as? [AXUIElement] ?? []
        for (i, child) in children.enumerated() { queue.append((child, path + "." + String(i))) }

        var names: CFArray?
        AXUIElementCopyActionNames(element, &names)
        let enabled = attribute(element, "AXEnabled") as? Bool ?? true
        let press = enabled && ((names as? [String]) ?? []).contains("AXPress")
        var writable = DarwinBoolean(false)
        let editable = enabled && ["AXTextField", "AXTextArea", "AXComboBox"].contains(role) &&
            AXUIElementIsAttributeSettable(element, "AXValue" as CFString, &writable) == .success && writable.boolValue
        var label = string(element, "AXTitle")
        if label.isEmpty { label = string(element, "AXDescription") }
        if label.isEmpty { label = string(element, "AXPlaceholderValue") }
        if label.isEmpty && role == "AXStaticText" { label = string(element, "AXValue") }
        if !press && !editable && label.isEmpty { continue }
        let identity = [app.bundleIdentifier ?? "", String(app.processIdentifier), title, windowID, path,
                        role, subrole, string(element, "AXIdentifier"), label]
        guard let key = try? JSONEncoder().encode(identity) else { fail("无法标识控件") }
        let target = SHA256.hash(data: key).prefix(10).map { String(format: "%02x", $0) }.joined()
        let actions = (press ? ["click"] : []) + (editable ? ["setText"] : [])
        if action == "inspect" {
            var item: Object = ["role": role, "label": label]
            if !actions.isEmpty { item["target"] = target; item["actions"] = actions }
            controls.append(item)
        } else if target == input["target"] {
            guard actions.contains(action) else { fail("控件不支持该操作，请重新查看") }
            let result: AXError
            if action == "click" {
                result = AXUIElementPerformAction(element, "AXPress" as CFString)
            } else {
                guard let text = input["text"] else { fail("缺少要填写的文本") }
                result = AXUIElementSetAttributeValue(element, "AXValue" as CFString, text as CFString)
                if result == .success && string(element, "AXValue") != text {
                    fail("已请求填写，但无法确认控件内容，请检查应用")
                }
            }
            guard result == .success else { fail("控件操作失败 · AX \(result.rawValue)") }
            finish(["app": describe(app), "window": title, "action": action, "label": label])
        }
    }
    guard action == "inspect" else { fail("目标已变化或不存在，请重新 inspect 并确认控件") }
    var result: Object = ["app": describe(app), "window": title, "controls": controls]
    if app.bundleIdentifier == "com.tencent.xinWeChat" {
        result["draftHint"] = "当前会话可用 draft 配合 recipient 和 text 核对标题后填入草稿。"
    }
    finish(result)
}

let data = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode([String: String].self, from: data),
      let action = input["action"] else { fail("桌面操作参数无效") }
if action == "status" {
    finish(["platform": "macOS", "accessibility": AXIsProcessTrusted(), "screenCapture": CGPreflightScreenCaptureAccess()])
}
let running = workspace.runningApplications.filter { $0.activationPolicy == .regular }
if action == "list" { finish(["apps": running.map(describe)]) }
guard let name = input["app"] else { fail("请指定应用名称或 Bundle ID") }
let matches = running.filter { $0.bundleIdentifier == name || $0.localizedName == name }
if matches.count > 1 { fail("有多个同名应用，请用 Bundle ID 或关闭重复实例") }
if action == "open" {
    let installed = workspace.urlForApplication(withBundleIdentifier: name)
    let folders = FileManager.default.urls(for: .applicationDirectory, in: [.userDomainMask, .localDomainMask, .systemDomainMask])
    let candidates = folders.flatMap { [$0, $0.appendingPathComponent("Utilities")] }
    let filename = name.hasSuffix(".app") ? name : name + ".app"
    let url = matches.first?.bundleURL ?? installed ?? candidates.map { $0.appendingPathComponent(filename) }
        .first { Bundle(url: $0)?.executableURL != nil }
    guard let url = url, url.pathExtension == "app" else { fail("未找到应用，请确认名称或 Bundle ID") }
    workspace.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration()) { app, error in
        if let app = app { finish(describe(app)) }
        fail(error?.localizedDescription ?? "启动应用失败")
    }
    RunLoop.main.run()
    fail("未收到应用启动结果")
}
guard let app = matches.first else { fail("未找到正在运行的应用，请先 list 或 open") }
snapshot(app, input: input)
