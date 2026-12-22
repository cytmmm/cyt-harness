import AppKit
import ApplicationServices
import ScreenCaptureKit
import CoreImage
import Vision

func stage(_ name: String) {
    FileHandle.standardError.write(Data(("CYT_STAGE " + name + "\n").utf8))
}

struct DraftError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct Word {
    let value: String
    let bounds: CGRect
}

func recognize(_ source: CGImage, in region: CGRect? = nil) throws -> [Word] {
    let image: CGImage
    let origin: CGPoint
    if let region {
        let rect = region.integral.intersection(CGRect(x: 0, y: 0, width: source.width, height: source.height))
        guard !rect.isEmpty, let crop = source.cropping(to: rect) else { throw DraftError("无法裁剪微信识别区域") }
        image = crop
        origin = rect.origin
    } else {
        image = source
        origin = .zero
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { observation in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        let box = observation.boundingBox
        return Word(value: candidate.string, bounds: CGRect(
            x: origin.x + box.minX * CGFloat(image.width), y: origin.y + (1 - box.maxY) * CGFloat(image.height),
            width: box.width * CGFloat(image.width), height: box.height * CGFloat(image.height)))
    }
}

struct ChatLayout {
    let editor: CGRect
    let header: CGRect
    let messages: CGRect
    let scale: CGFloat
    var point: CGPoint { CGPoint(x: editor.midX, y: editor.midY) }

    // Find long contrast edges where the conversation list and input toolbar
    // meet the chat. Do not click at a fixed fraction of the screen.
    init(image: CGImage, windowWidth: CGFloat) throws {
        let w = image.width, h = image.height
        guard windowWidth > 0 && w >= 400 && h >= 300 else { throw DraftError("请展开微信主窗口") }
        let s = CGFloat(w) / windowWidth
        scale = s
        var pixels = [UInt8](repeating: 0, count: w * h)
        try pixels.withUnsafeMutableBytes { bytes in
            guard let ctx = CGContext(data: bytes.baseAddress, width: w, height: h, bitsPerComponent: 8,
                bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
            else { throw DraftError("无法分析窗口图像") }
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        func edge(_ range: Range<Int>, cross: Range<Int>, vertical: Bool) throws -> Int {
            var best = 0, hits = 0
            for i in range {
                var up = 0, down = 0
                for j in cross {
                    let offset = vertical ? j * w + i : i * w + j
                    let difference = Int(pixels[offset]) - Int(pixels[offset - (vertical ? 1 : w)])
                    if difference >= 5 { up += 1 }
                    if difference <= -5 { down += 1 }
                }
                if max(up, down) > hits { hits = max(up, down); best = i }
            }
            guard hits * 10 > cross.count * 7 else {
                throw DraftError("未识别出会话栏和输入区分隔线，请打开微信主窗口并展开聊天区域")
            }
            return best
        }
        let left = try edge((w / 7)..<(w * 3 / 5), cross: (h / 8)..<(h * 9 / 10), vertical: true)
        let width = w - left
        let top = try edge((h / 2)..<(h * 9 / 10), cross: (left + width / 12)..<(w - width / 12), vertical: false)
        let input = CGRect(x: CGFloat(left) + 12*s, y: CGFloat(top) + 43*s,
                           width: CGFloat(width) - 24*s, height: CGFloat(h - top) - 94*s)
        guard input.size.height >= 20*s && input.size.width >= 140*s else {
            throw DraftError("输入区太小，请向上拖动微信输入区分隔线")
        }
        editor = input
        let headerHeight = min(70*s, CGFloat(h) * 0.14)
        messages = CGRect(x: CGFloat(left) + 4*s, y: headerHeight, width: CGFloat(width) - 8*s,
                          height: CGFloat(top) - headerHeight)
        header = CGRect(x: CGFloat(left) + 4*s, y: 0, width: CGFloat(width) - 8*s,
                        height: headerHeight)
    }

    func checkTitle(_ words: [Word], recipient: String) throws {
        let title = words.filter { header.contains($0.bounds) && $0.bounds.minX < header.minX + 80*scale }
        guard title.count == 1, let word = title.first else { throw DraftError("无法唯一识别微信顶部会话标题") }
        func normalize(_ text: String) -> String {
            text.precomposedStringWithCanonicalMapping.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: #"(?<=\p{Han})\s+(?=\p{Han})"#, with: "", options: .regularExpression)
        }
        let actual = normalize(word.value)
        let withoutCount = actual.replacingOccurrences(of: #"\s*[\(（]\s*[0-9]+\s*[\)）]$"#, with: "", options: .regularExpression)
        guard actual == normalize(recipient) || withoutCount == normalize(recipient) else {
            throw DraftError("微信顶部标题与指定会话不一致，请确认选中了目标聊天")
        }
    }

    func visibleLines(_ words: [Word]) -> [String] {
        words.filter { messages.contains($0.bounds) }
            .sorted { $0.bounds.midY < $1.bounds.midY }
            .map(\.value)
    }

    func draft(_ words: [Word]) -> String {
        let rows = words.filter { editor.contains(CGPoint(x: $0.bounds.midX, y: $0.bounds.midY)) }
        return rows.sorted { $0.bounds.midY < $1.bounds.midY }.map(\.value).joined(separator: "\n")
    }
}

func checkFront(_ app: NSRunningApplication, _ window: SCWindow) throws {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
          let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
          let first = list.first(where: { ($0[kCGWindowLayer as String] as? Int) == 0 }),
          first[kCGWindowNumber as String] as? CGWindowID == window.windowID,
          let bounds = first[kCGWindowBounds as String] as? [String: CGFloat],
          bounds["X"] == window.frame.minX, bounds["Y"] == window.frame.minY,
          bounds["Width"] == window.frame.width, bounds["Height"] == window.frame.height
    else { throw DraftError("微信窗口失去焦点或位置发生变化，请检查窗口") }
}

// The Swift CLI has no AppKit application lifecycle. Establish the WindowServer
// connection on the main thread before ScreenCaptureKit queries display geometry.
@MainActor
func initializeGraphics() throws {
    _ = NSApplication.shared
    guard !NSScreen.screens.isEmpty else {
        throw DraftError("未找到可用显示器，请在已登录的 macOS 图形桌面中运行")
    }
}

// A single-frame stream keeps an unresponsive screenshot callback from
// blocking the entire draft. All terminal events compete on one serial queue.
@available(macOS 14.0, *)
private final class WindowFrame: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let queue = DispatchQueue(label: "cyt.wechat.frame")
    private var reply: CheckedContinuation<CGImage, Error>?
    private var stream: SCStream?

    func start(_ filter: SCContentFilter, _ config: SCStreamConfiguration,
               _ continuation: CheckedContinuation<CGImage, Error>) {
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        self.stream = stream
        reply = continuation
        do { try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue) }
        catch { self.stream = nil; reply = nil; continuation.resume(throwing: error); return }
        queue.asyncAfter(deadline: .now() + 5) { [self] in
            finish(.failure(DraftError("微信窗口在 5 秒内没有返回画面，请检查窗口是否可见、是否最小化")))
        }
        stream.startCapture { [weak self] error in
            if let error { self?.failed(error) }
        }
    }

    private func failed(_ error: Error) {
        queue.async { self.finish(.failure(error)) }
    }

    private func finish(_ result: Result<CGImage, Error>) {
        guard let pending = reply else { return }
        reply = nil
        let current = stream
        stream = nil
        current?.stopCapture { _ in }
        pending.resume(with: result)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { failed(error) }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard reply != nil, type == .screen, sample.isValid,
              let metadata = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let raw = metadata.first?[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete,
              let buffer = sample.imageBuffer else { return }
        let image = CIImage(cvPixelBuffer: buffer)
        guard let frame = CIContext().createCGImage(image, from: image.extent) else {
            finish(.failure(DraftError("无法转换微信窗口画面")))
            return
        }
        finish(.success(frame))
    }
}

@available(macOS 14.0, *)
@MainActor
func capture(_ window: SCWindow) async throws -> CGImage {
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let config = SCStreamConfiguration()
    config.width = Int(window.frame.width * CGFloat(filter.pointPixelScale))
    config.height = Int(window.frame.height * CGFloat(filter.pointPixelScale))
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.queueDepth = 3
    return try await withCheckedThrowingContinuation { reply in
        WindowFrame().start(filter, config, reply)
    }
}

func editableAt(_ app: NSRunningApplication, _ p: CGPoint) throws -> AXUIElement? {
    var element: AXUIElement?
    let code = AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &element)
    var pid: pid_t = 0
    guard code == .success, let hit = element, AXUIElementGetPid(hit, &pid) == .success, pid == app.processIdentifier
    else { throw DraftError("输入区被遮挡或不属于微信，已停止") }
    var writable = DarwinBoolean(false)
    func field(_ key: String) -> String {
        var value: CFTypeRef?
        AXUIElementCopyAttributeValue(hit, key as CFString, &value)
        return value as? String ?? ""
    }
    let role = field("AXRole")
    guard !field("AXSubrole").contains("Secure") && !role.contains("Secure") && role != "AXButton" else {
        throw DraftError("此位置不是可用的聊天输入区")
    }
    guard ["AXTextField", "AXTextArea"].contains(role),
          AXUIElementIsAttributeSettable(hit, "AXValue" as CFString, &writable) == .success, writable.boolValue else { return nil }
    guard field("AXValue").isEmpty else { throw DraftError("输入框已有草稿，已停止") }
    return hit
}

func click(_ point: CGPoint, pid: pid_t) throws {
    for type in [CGEventType.leftMouseDown, .leftMouseUp] {
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
        else { throw DraftError("无法创建点击事件") }
        event.setIntegerValueField(.mouseEventClickState, value: 1)
        event.postToPid(pid)
    }
}

func typeText(_ text: String, app: NSRunningApplication, window: SCWindow) throws {
    for character in text {
        try checkFront(app, window)
        let units = Array(String(character).utf16)
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            else { throw DraftError("无法创建键盘事件，请检查草稿") }
            event.flags = []
            event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            event.postToPid(app.processIdentifier)
        }
    }
}

struct ChatFrame {
    let window: SCWindow
    let layout: ChatLayout
    let image: CGImage
}

@MainActor
func wechat() throws -> NSRunningApplication {
    guard CGPreflightScreenCaptureAccess() else { throw DraftError("请在系统设置 → 隐私与安全性 → 屏幕与系统音频录制中允许终端并重启") }
    let matches = NSRunningApplication.runningApplications(withBundleIdentifier: "com.tencent.xinWeChat")
    guard matches.count == 1, let app = matches.first else { throw DraftError("请先打开一个微信实例和目标会话") }
    return app
}

// Keep AppKit on the main actor, but allow it to service events during Vision work.
func scan(_ image: CGImage, region: CGRect) async throws -> [Word] {
    try await Task.detached(priority: .userInitiated) {
        try recognize(image, in: region)
    }.value
}

@available(macOS 14.0, *)
@MainActor
func identify(_ window: SCWindow, recipient: String, progress: (String) -> Void) async throws -> ChatFrame {
    progress("截取微信窗口")
    let image = try await capture(window)
    progress("定位会话栏和输入区")
    let width = window.frame.width
    let layout = try await Task.detached(priority: .userInitiated) {
        try ChatLayout(image: image, windowWidth: width)
    }.value
    progress("识别顶部会话标题")
    try layout.checkTitle(await scan(image, region: layout.header), recipient: recipient)
    return ChatFrame(window: window, layout: layout, image: image)
}

@available(macOS 14.0, *)
@MainActor
func locate(_ app: NSRunningApplication, recipient: String, progress: (String) -> Void = { _ in }) async throws -> ChatFrame {
    progress("枚举可见微信窗口")
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let windows = content.windows.filter {
        $0.owningApplication?.processID == app.processIdentifier && $0.windowLayer == 0 &&
        $0.isOnScreen && $0.frame.width >= 350 && $0.frame.height >= 280
    }
    var found: ChatFrame?
    var failure = DraftError("未找到可见微信主窗口，请展开目标聊天并保持窗口未最小化")
    for (index, window) in windows.enumerated() {
        let frame: ChatFrame
        do {
            frame = try await identify(window, recipient: recipient) { progress($0 + " · \(index + 1)/\(windows.count)") }
        } catch let error as DraftError { failure = error; continue }
        guard found == nil else { throw DraftError("多个窗口匹配同一会话，请只保留一个目标窗口") }
        found = frame
    }
    guard let frame = found else { throw failure }
    return frame
}

@available(macOS 14.0, *)
@MainActor
func checkedEditor(_ window: SCWindow, recipient: String, previous: ChatLayout? = nil) async throws -> (ChatLayout, String) {
    let frame = try await identify(window, recipient: recipient, progress: stage)
    if let previous, previous.editor != frame.layout.editor {
        throw DraftError("微信输入区位置已变化，已停止")
    }
    stage("识别输入框内容")
    let words = try await scan(frame.image, region: frame.layout.editor)
    return (frame.layout, frame.layout.draft(words))
}

@MainActor
func raiseChat(_ app: NSRunningApplication, window: SCWindow? = nil) {
    app.unhide()
    app.activate(options: [])
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 2)
    AXUIElementSetAttributeValue(root, "AXFrontmost" as CFString, kCFBooleanTrue)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(root, "AXWindows" as CFString, &value) == .success,
          let items = value as? [AXUIElement] else { return }
    for item in items {
        if let window {
            var pos = CGPoint.zero, size = CGSize.zero
            guard AXUIElementCopyAttributeValue(item, "AXPosition" as CFString, &value) == .success,
                  AXValueGetValue(value as! AXValue, .cgPoint, &pos),
                  AXUIElementCopyAttributeValue(item, "AXSize" as CFString, &value) == .success,
                  AXValueGetValue(value as! AXValue, .cgSize, &size),
                  CGRect(origin: pos, size: size).integral == window.frame.integral else { continue }
        } else if items.count != 1 { return }
        AXUIElementSetAttributeValue(item, "AXMinimized" as CFString, kCFBooleanFalse)
        AXUIElementPerformAction(item, "AXRaise" as CFString)
        break
    }
}

@available(macOS 14.0, *)
@MainActor
func compose(recipient: String, text: String) async throws {
    guard AXIsProcessTrusted() else { throw DraftError("请在系统设置中为启动 CYT 的终端开启辅助功能权限") }
    stage("检查微信和录屏权限")
    let app = try wechat()
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 2)
    stage("激活微信")
    raiseChat(app)
    stage("等待微信窗口显示")
    let deadline = ContinuousClock.now + .seconds(5)
    var candidate: ChatFrame?
    while candidate == nil {
        try await Task.sleep(for: .milliseconds(250))
        do { candidate = try await locate(app, recipient: recipient, progress: stage) }
        catch let error as DraftError { if ContinuousClock.now >= deadline { throw error } }
    }
    guard let frame = candidate else { throw DraftError("无法选定微信会话") }
    let window = frame.window
    stage("核对微信窗口焦点")
    raiseChat(app, window: window)
    let focusDeadline = ContinuousClock.now + .seconds(3)
    while true {
        try await Task.sleep(for: .milliseconds(150))
        do { try checkFront(app, window); break }
        catch { if ContinuousClock.now >= focusDeadline { throw error } }
    }
    let (layout, existing) = try await checkedEditor(window, recipient: recipient)
    guard existing.isEmpty else { throw DraftError("输入区已有内容，保留原草稿") }
    let point = CGPoint(x: window.frame.minX + layout.point.x / layout.scale,
                        y: window.frame.minY + layout.point.y / layout.scale)
    stage("检查输入框")
    let field = try editableAt(app, point)
    try checkFront(app, window)
    if let field {
        stage("填写草稿")
        guard AXUIElementSetAttributeValue(field, "AXValue" as CFString, text as CFString) == .success
        else { throw DraftError("微信拒绝写入控件，请检查草稿") }
    } else {
        stage("定位输入焦点")
        try click(point, pid: app.processIdentifier)
        try await Task.sleep(for: .milliseconds(200))
        let (_, focused) = try await checkedEditor(window, recipient: recipient, previous: layout)
        guard focused.isEmpty else { throw DraftError("点击后输入区已有文字，已停止") }
        _ = try editableAt(app, point)
        stage("键盘输入草稿")
        try typeText(text, app: app, window: window)
    }
    stage("核验已填写的草稿")
    try await Task.sleep(for: .milliseconds(400))
    let (_, after) = try await checkedEditor(window, recipient: recipient, previous: layout)
    try checkFront(app, window)
    guard after == text else { throw DraftError("已尝试输入，但 OCR 无法核实完整草稿。请查看微信，勿重复输入") }
    print(field == nil ? #"{"method":"keyboard","verified":true,"sent":false}"# : #"{"method":"accessibility","verified":true,"sent":false}"#)
}

// A first sample or a resumed chat establishes a baseline. Only an overlapping
// suffix can establish which visible lines were appended after scrolling.
struct Timeline {
    var previous: [String]?
    mutating func update(_ lines: [String]) -> [String] {
        defer { previous = lines }
        guard let old = previous else { return [] }
        if old.isEmpty { return lines }
        for overlap in stride(from: min(old.count, lines.count), through: 1, by: -1) {
            if old.suffix(overlap).elementsEqual(lines.prefix(overlap)) {
                return Array(lines.dropFirst(overlap))
            }
        }
        return []
    }
}

func output(_ event: [String: Any]) throws {
    var data = try JSONSerialization.data(withJSONObject: event)
    data.append(10)
    FileHandle.standardOutput.write(data)
}

@available(macOS 14.0, *)
@MainActor
func watch(recipient: String) async throws {
    let app = try wechat()
    var timeline = Timeline()
    var windowID: CGWindowID?
    var paused: String?
    while !app.isTerminated && getppid() != 1 {
        do {
            let frame = try await locate(app, recipient: recipient)
            if frame.window.windowID != windowID {
                timeline = Timeline()
                windowID = frame.window.windowID
            }
            let baseline = timeline.previous == nil
            let words = try await scan(frame.image, region: frame.layout.messages)
            let lines = timeline.update(frame.layout.visibleLines(words))
            if baseline { try output(["state": "watching"]) }
            if !lines.isEmpty { try output(["state": "lines", "lines": lines]) }
            paused = nil
        } catch let error as DraftError {
            timeline = Timeline()
            if paused != error.message { try output(["state": "paused", "reason": error.message]) }
            paused = error.message
        }
        try await Task.sleep(for: .seconds(3))
    }
    throw DraftError("微信已退出，监听结束")
}

// Desktop entry point
let data = FileHandle.standardInput.readDataToEndOfFile()
Task { @MainActor in
    do {
        let input = try JSONDecoder().decode([String: String].self, from: data)
        guard #available(macOS 14.0, *) else { throw DraftError("窗口截图需要 macOS 14 或更新版本") }
        if input["action"] == "draft" { stage("初始化窗口服务") }
        try initializeGraphics()
        if input["action"] == "watch", let recipient = input["recipient"], !recipient.isEmpty {
            try await watch(recipient: recipient)
            exit(0)
        }
        guard let recipient = input["recipient"], let text = input["text"], !recipient.isEmpty, !text.isEmpty,
              text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
        else { throw DraftError("请指定会话和单行草稿") }
        try await compose(recipient: recipient, text: text)
        exit(0)
    } catch {
        FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
        exit(1)
    }
}
RunLoop.main.run()
