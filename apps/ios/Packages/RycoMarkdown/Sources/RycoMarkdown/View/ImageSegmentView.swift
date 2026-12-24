import ImageIO
import RycoDesign
import SwiftUI

/// An image in a box that has its final size before the image is there, so nothing moves when it
/// arrives.
final class ImageSegmentView: FlippedView, SegmentView {
  private let link: MarkdownLink
  private let load: @MainActor () -> MarkdownImageLoader?
  private let background = ColorView(.mdCodeBg)
  private let picture = FlippedView()
  private var task: Task<Void, Never>?
  private var failure: ContinuousClock.Instant?

  init(_ image: ImageElement, load: @escaping @MainActor () -> MarkdownImageLoader?) {
    link = image.link
    self.load = load
    super.init(frame: .zero)
    addSubview(background)
    addSubview(picture)
    #if canImport(UIKit)
      let layer = layer
      isAccessibilityElement = true
      accessibilityTraits = .image
      accessibilityLabel = image.alternative.isEmpty ? "Image" : image.alternative
    #else
      wantsLayer = true
      picture.wantsLayer = true
      guard let layer else { return }
    #endif
    layer.cornerRadius = 10
    layer.cornerCurve = .continuous
    layer.masksToBounds = true
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  func update(_ segment: Segment, frame: CGRect, visible: CGRect) {
    move(to: frame)
    let bounds = CGRect(origin: .zero, size: frame.size)
    background.move(to: bounds)
    picture.move(to: bounds)
    if task == nil { start() }
  }

  /// Tries again after a failure, such as a lost connection to the machine that has the file. Not
  /// more than every few seconds, since this is called whenever SwiftUI updates the view.
  func retry() {
    guard let failure else { return }
    self.failure = nil
    start(at: failure + .seconds(3))
  }

  private func start(at time: ContinuousClock.Instant? = nil) {
    guard frame.width > 0 else { return }
    // Three pixels a point, the most an iPhone has.
    let pixels = Int(max(frame.width, frame.height) * 3)
    task = Task { [weak self, link] in
      if let time {
        do { try await Task.sleep(until: time) } catch { return }
      }
      guard let load = self?.load() else {
        self?.task = nil
        return
      }
      if let data = try? await load(link), let image = await Self.decode(data, pixels) {
        self?.show(image)
      } else {
        // A failed image stays an empty box above its description.
        self?.failure = .now
      }
    }
  }

  func detach() {
    task?.cancel()
    removeFromSuperview()
  }

  private func show(_ image: CGImage) {
    #if canImport(UIKit)
      let layer = picture.layer
    #else
      guard let layer = picture.layer else { return }
    #endif
    layer.contentsGravity = .resizeAspect
    layer.contents = image
  }

  @concurrent
  private static func decode(_ data: Data, _ pixels: Int) async -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(
      source, 0,
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: pixels,
        kCGImageSourceShouldCacheImmediately: true,
      ] as CFDictionary)
  }
}

/// A line across the text.
final class RuleSegmentView: FlippedView, SegmentView {
  private let line = ColorView(.mdHr)

  init() {
    super.init(frame: .zero)
    addSubview(line)
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  func update(_ segment: Segment, frame: CGRect, visible: CGRect) {
    move(to: frame)
    line.move(to: CGRect(origin: .zero, size: frame.size))
  }
}
