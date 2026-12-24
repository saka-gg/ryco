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
  #if canImport(UIKit)
    /// In place of an image that waits for a tap.
    private var question: UILabel?
  #endif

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

  private func start(at time: ContinuousClock.Instant? = nil, asked: Bool = false) {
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
      // A failed image stays an empty box above its description.
      switch try? await load(link, asked) {
      case .data(let data):
        if let image = await Self.decode(data, pixels) {
          self?.show(image)
        } else {
          self?.failure = .now
        }
      case .ask(let label): self?.ask(label)
      case nil: self?.failure = .now
      }
    }
  }

  private func ask(_ label: String) {
    #if canImport(UIKit)
      let question = UILabel(frame: bounds.insetBy(dx: 12, dy: 12))
      question.text = label
      question.textAlignment = .center
      question.numberOfLines = 0
      question.font = .preferredFont(forTextStyle: .footnote)
      question.textColor = RycoColorToken.foregroundMuted.platformColor
      question.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      addSubview(question)
      self.question = question
      accessibilityTraits = [.image, .button]
      accessibilityHint = label
      addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(loadAsked)))
    #endif
  }

  #if canImport(UIKit)
    @objc private func loadAsked(_ tap: UITapGestureRecognizer) {
      removeGestureRecognizer(tap)
      question?.removeFromSuperview()
      question = nil
      accessibilityTraits = .image
      accessibilityHint = nil
      start(asked: true)
    }

    override func accessibilityActivate() -> Bool {
      guard question != nil, let tap = gestureRecognizers?.first as? UITapGestureRecognizer else {
        return false
      }
      loadAsked(tap)
      return true
    }
  #endif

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

  /// A small file can hold an image that takes gigabytes once it is decoded.
  private nonisolated static let maximumPixels = 100_000_000

  @concurrent
  private static func decode(_ data: Data, _ pixels: Int) async -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let about = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = about[kCGImagePropertyPixelWidth] as? Int,
      let height = about[kCGImagePropertyPixelHeight] as? Int,
      width > 0, height > 0, width <= maximumPixels / height
    else { return nil }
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
