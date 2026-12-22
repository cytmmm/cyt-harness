let width = 1800, height = 1200
let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
context.setFillColor(CGColor(gray: 1, alpha: 1))
context.fill(CGRect(x: 0, y: 0, width: width, height: height))
context.setFillColor(CGColor(gray: 0.8, alpha: 1))
context.fill(CGRect(x: 0, y: 0, width: 560, height: height))
context.fill(CGRect(x: 560, y: 330, width: 1240, height: 2))
let canvas = NSGraphicsContext(cgContext: context, flipped: false)
NSGraphicsContext.current = canvas
func label(_ value: String, _ x: Int, _ y: Int) {
    (value as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: [
        .font: NSFont.systemFont(ofSize: 36), .foregroundColor: NSColor.black])
}
label("文件传输助手", 600, 1100)
label("其他会话", 120, 1000)
let blank = context.makeImage()!
let layout = try ChatLayout(image: blank, windowWidth: 900)
precondition(layout.point.y > 960 && layout.point.y < 1100 && layout.point.x > 560)
let initial = try recognize(blank, in: layout.header)
precondition(!initial.contains { $0.value == "其他会话" })
try layout.checkTitle(initial, recipient: "文件传输助手")
precondition(layout.draft(initial).isEmpty)
do {
    try layout.checkTitle(initial, recipient: "其他会话")
    fatalError("侧栏被错误识别为会话标题")
} catch is DraftError {}
label("早上好", 620, 160)
let words = try recognize(context.makeImage()!, in: layout.editor)
precondition(!words.contains { $0.value == "文件传输助手" })
precondition(layout.draft(words) == "早上好")
var timeline = Timeline()
precondition(timeline.update(["旧", "原文"]).isEmpty)
precondition(timeline.update(["旧", "原文"]).isEmpty)
precondition(timeline.update(["原文", "新增"]) == ["新增"])
precondition(timeline.update(["原文", "新增", "新增"]) == ["新增"])
precondition(timeline.update(["其他历史"]).isEmpty)
var empty = Timeline()
precondition(empty.update([]).isEmpty)
precondition(empty.update(["首条"]) == ["首条"])
let title = Word(value: "文件 传输助手（12）", bounds: CGRect(x: 610, y: 32, width: 250, height: 32))
try layout.checkTitle([title], recipient: "文件传输助手")
let incoming = Word(value: "聊天内容", bounds: CGRect(x: 650, y: 540, width: 160, height: 42))
precondition(layout.visibleLines(words + [incoming]) == ["聊天内容"])
print("verified")
