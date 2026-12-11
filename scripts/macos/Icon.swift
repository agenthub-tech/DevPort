import AppKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let transform = AffineTransform(scale: CGFloat(pixels) / 1024)
        (transform as NSAffineTransform).concat()
        let background = NSBezierPath(roundedRect: NSRect(x: 60, y: 60, width: 904, height: 904), xRadius: 204, yRadius: 204)
        NSGradient(starting: NSColor(srgbRed: 0.15, green: 0.25, blue: 0.65, alpha: 1), ending: NSColor(srgbRed: 0.07, green: 0.68, blue: 0.72, alpha: 1))!.draw(in: background, angle: 45)
        let port = NSBezierPath()
        port.move(to: NSPoint(x: 310, y: 275))
        port.line(to: NSPoint(x: 310, y: 749))
        port.line(to: NSPoint(x: 500, y: 749))
        port.curve(to: NSPoint(x: 500, y: 275), controlPoint1: NSPoint(x: 810, y: 749), controlPoint2: NSPoint(x: 810, y: 275))
        port.line(to: NSPoint(x: 430, y: 275))
        port.lineWidth = 76
        port.lineCapStyle = .round
        port.lineJoinStyle = .round
        NSColor.white.setStroke()
        port.stroke()
        let arrow = NSBezierPath()
        arrow.move(to: NSPoint(x: 215, y: 512))
        arrow.line(to: NSPoint(x: 505, y: 512))
        arrow.move(to: NSPoint(x: 442, y: 580))
        arrow.line(to: NSPoint(x: 510, y: 512))
        arrow.line(to: NSPoint(x: 442, y: 444))
        arrow.lineWidth = 44
        arrow.lineCapStyle = .round
        arrow.lineJoinStyle = .round
        NSColor(srgbRed: 0.65, green: 1, blue: 0.9, alpha: 1).setStroke()
        arrow.stroke()
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        try bitmap.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent("icon_\(size)x\(size)\(suffix).png"))
    }
}
