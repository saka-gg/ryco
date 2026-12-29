import RycoDesign
import SwiftUI

/// A rounded box with a hairline border that clips what is in it.
class CardView: PlatformView {
  private let fill: RycoPlatformColor?
  private let border: RycoPlatformColor

  init(fill: RycoColorToken?, border: RycoColorToken, radius: CGFloat) {
    self.fill = fill?.sharedColor
    self.border = border.sharedColor
    super.init(frame: .zero)
    #if canImport(UIKit)
      registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: CardView, _) in
        view.updateColors()
      }
      let layer = layer
    #else
      wantsLayer = true
      guard let layer else { return }
    #endif
    layer.cornerRadius = radius
    layer.cornerCurve = .continuous
    layer.borderWidth = 1
    layer.masksToBounds = true
    updateColors()
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  /// Layers keep a color, not one that follows the appearance.
  private func updateColors() {
    #if canImport(UIKit)
      backgroundColor = fill
      layer.borderColor = border.resolvedColor(with: traitCollection).cgColor
    #else
      effectiveAppearance.performAsCurrentDrawingAppearance {
        layer?.backgroundColor = fill?.cgColor
        layer?.borderColor = border.cgColor
      }
    #endif
  }

  #if !canImport(UIKit)
    override var isFlipped: Bool { true }

    override func viewDidChangeEffectiveAppearance() {
      super.viewDidChangeEffectiveAppearance()
      updateColors()
    }
  #endif
}

/// Scrolls sideways only.
final class SidewaysScrollView: PlatformScrollView {
  let content: PlatformView

  init(_ content: PlatformView) {
    self.content = content
    super.init(frame: .zero)
    #if canImport(UIKit)
      addSubview(content)
      bounces = false
      showsHorizontalScrollIndicator = false
      showsVerticalScrollIndicator = false
      scrollsToTop = false
      contentInsetAdjustmentBehavior = .never
    #else
      documentView = content
      drawsBackground = false
      hasHorizontalScroller = false
      hasVerticalScroller = false
      verticalScrollElasticity = .none
      horizontalScrollElasticity = .none
    #endif
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  func layOut(_ frame: CGRect, contentSize size: CGSize) {
    move(to: frame)
    content.move(to: CGRect(origin: .zero, size: size))
    #if canImport(UIKit)
      if contentSize != size { contentSize = size }
    #endif
  }

  /// As far as it takes to see all of `rect` with a little around it.
  func reveal(_ rect: CGRect) {
    let wanted = CGRect(x: rect.minX - 24, y: 0, width: rect.width + 48, height: 1)
    #if canImport(UIKit)
      let shown = bounds
    #else
      let shown = contentView.bounds
    #endif
    var x = shown.minX
    if wanted.maxX > shown.maxX { x = wanted.maxX - shown.width }
    if wanted.minX < x { x = wanted.minX }
    x = max(0, min(x, content.frame.width - shown.width))
    if x == shown.minX { return }
    #if canImport(UIKit)
      contentOffset.x = x
    #else
      contentView.scroll(to: CGPoint(x: x, y: 0))
    #endif
  }

  #if !canImport(UIKit)
    /// Scrolling up and down is for the view around this one.
    override func scrollWheel(with event: NSEvent) {
      if abs(event.scrollingDeltaY) > abs(event.scrollingDeltaX) {
        nextResponder?.scrollWheel(with: event)
      } else {
        super.scrollWheel(with: event)
      }
    }
  #endif
}

/// A plain view whose origin is at the top on the Mac too.
class FlippedView: PlatformView {
  #if !canImport(UIKit)
    override var isFlipped: Bool { true }
  #endif
}
