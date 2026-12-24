import ImageIO
import RycoDesign
import SwiftUI
import Testing

@testable import RycoMarkdown

/// Draws sample documents to PNG files to look at, in
/// `~/Library/Caches/ryco-native/markdown-renders`. On Catalyst the copy buttons are missing: SwiftUI
/// draws nothing in a test without an app.
@MainActor @Suite(.serialized)
struct RenderTests {
  @Test(arguments: ["reply", "features"], [false, true])
  func draws(_ name: String, isDark: Bool) async throws {
    let image = try await render(Samples.text(name), isDark: isDark)
    try save(image, "\(name)-\(isDark ? "dark" : "light")")
    #expect(image.width == Int((353 + 40) * scale))
  }

  @Test func drawsLargeText() async throws {
    let image = try await render(
      Samples.reply, isDark: true, typography: RycoTypography(baseSize: 21))
    try save(image, "reply-large")
  }

  private let scale: CGFloat = 2

  private func render(
    _ text: String, isDark: Bool, typography: RycoTypography = RycoTypography()
  ) async throws -> CGImage {
    let container = MarkdownContainer()
    let picture = try pictureData()
    container.actions = MarkdownActions(open: { _ in }, loadImage: { _, _ in .data(picture) })
    let source = MarkdownSource(
      text: text, preservesLineBreaks: true,
      skills: [MarkdownSkill(name: "code-review", displayName: "Code Review")],
      typography: typography)
    let page = Page(isDark: isDark)
    page.addSubview(container)
    container.show(source)
    let size = container.size(for: ProposedViewSize(width: 353, height: nil))
    await container.document?.settle()
    page.frame = CGRect(x: 0, y: 0, width: size.width + 40, height: size.height + 40)
    container.frame = CGRect(x: 20, y: 20, width: size.width, height: size.height)
    container.visibleAreaForTests = CGRect(origin: .zero, size: size)
    // For the image, which decodes on another thread.
    try await Task.sleep(for: .milliseconds(150))
    return page.image(scale: scale)
  }

  private func pictureData() throws -> Data {
    let context = CGContext(
      data: nil, width: 400, height: 300, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    for step in 0..<20 {
      context.setFillColor(red: 0.2, green: CGFloat(step) / 20, blue: 0.7, alpha: 1)
      context.fill(CGRect(x: step * 20, y: 0, width: 20, height: 300))
    }
    return try png(context.makeImage()!)
  }

  private func png(_ image: CGImage) throws -> Data {
    let data = NSMutableData()
    let destination = try #require(
      CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    CGImageDestinationFinalize(destination)
    return data as Data
  }

  private func save(_ image: CGImage, _ name: String) throws {
    #if canImport(UIKit)
      let platform = "uikit"
    #else
      let platform = "appkit"
    #endif
    let folder = URL(filePath: NSHomeDirectory())
      .appending(path: "Library/Caches/ryco-native/markdown-renders/\(platform)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try png(image).write(to: folder.appending(path: "\(name).png"))
  }
}

/// The screen behind a document.
private final class Page: PlatformView {
  init(isDark: Bool) {
    super.init(frame: .zero)
    #if canImport(UIKit)
      overrideUserInterfaceStyle = isDark ? .dark : .light
      backgroundColor = RycoColorToken.screen.platformColor
    #else
      appearance = NSAppearance(named: isDark ? .darkAqua : .aqua)
    #endif
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  #if canImport(UIKit)
    func image(scale: CGFloat) -> CGImage {
      // Without a window, views learn about the appearance only when asked to.
      func updateTraits(_ view: UIView) {
        view.updateTraitsIfNeeded()
        view.setNeedsDisplay()
        view.subviews.forEach(updateTraits)
      }
      updateTraits(self)
      layoutIfNeeded()
      let format = UIGraphicsImageRendererFormat()
      format.scale = scale
      return UIGraphicsImageRenderer(bounds: bounds, format: format).image { context in
        traitCollection.performAsCurrent { layer.render(in: context.cgContext) }
      }.cgImage!
    }
  #else
    override var isFlipped: Bool { true }

    override func draw(_ rect: NSRect) {
      RycoColorToken.screen.platformColor.setFill()
      bounds.fill()
    }

    func image(scale: CGFloat) -> CGImage {
      let window = NSWindow(
        contentRect: bounds, styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = self
      layoutSubtreeIfNeeded()
      let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * scale),
        pixelsHigh: Int(bounds.height * scale), bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0,
        bitsPerPixel: 0)!
      bitmap.size = bounds.size
      cacheDisplay(in: bounds, to: bitmap)
      return bitmap.cgImage!
    }
  #endif
}
