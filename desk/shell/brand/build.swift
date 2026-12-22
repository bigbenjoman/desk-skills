// Rebuild the checked-in PNGs and Dock icon with `swift build.swift` from this directory (macOS).
// The separately staged web UI uses the same vector in desk/ui/src/dispatch.svg.
import AppKit

func render(_ image: NSImage, size: Int, inset: Double = 0) -> Data {
    let canvas = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: canvas)
    let side = Double(size) - 2 * inset
    image.draw(in: NSRect(x: inset, y: inset, width: side, height: side))
    NSGraphicsContext.restoreGraphicsState()
    return canvas.representation(using: .png, properties: [:])!
}

let mark = NSImage(contentsOfFile: "dispatch.svg")!
let template = NSImage(contentsOfFile: "template.svg")!
for size in [16, 18, 24, 32, 36, 64, 128, 256, 512, 1024] {
    try render(mark, size: size).write(to: URL(fileURLWithPath: "dispatch-\(size).png"))
}
for (size, name) in [(16, "template-16"), (18, "DeskTemplate"), (32, "template-32"), (36, "DeskTemplate@2x")] {
    try render(template, size: size).write(to: URL(fileURLWithPath: "\(name).png"))
}

// The Dock tile occupies about 80.5% of the icon canvas, as in the approved icon construction.
// ICNS chunks contain a four-byte type, big-endian length (including header), and PNG payload.
func chunk(_ type: String, _ payload: Data) -> Data {
    var length = UInt32(payload.count + 8).bigEndian
    return Data(type.utf8) + Data(bytes: &length, count: 4) + payload
}
var icons = Data()
for (type, pixels) in [("icp4", 16), ("ic11", 32), ("icp5", 32), ("ic12", 64),
                       ("ic07", 128), ("ic13", 256), ("ic08", 256), ("ic14", 512),
                       ("ic09", 512), ("ic10", 1024)] {
    let inset = (Double(pixels) - (Double(pixels) * 0.805).rounded()) / 2
    icons.append(chunk(type, render(mark, size: pixels, inset: inset)))
}
try chunk("icns", icons).write(to: URL(fileURLWithPath: "Desk.icns"))
