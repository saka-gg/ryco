import RycoDesign
import SwiftUI

/// Shows a document's segments. It knows where all of them are, so it only makes views for those
/// near the screen.
final class MarkdownContainer: PlatformView {
  var actions: MarkdownActions? {
    didSet { for case let image as ImageSegmentView in views.values { image.retry() } }
  }
  var onResize: (() -> Void)?
  /// What a search marks.
  var highlight: MarkdownHighlight? {
    didSet {
      guard highlight != oldValue else { return }
      if highlight?.pattern != oldValue?.pattern {
        expression = highlight.flatMap {
          try? NSRegularExpression(pattern: $0.pattern, options: .caseInsensitive)
        }
      }
      reported = nil
      applyHighlight()
      redrawAll()
    }
  }
  /// Told where the match the reader is at is.
  var showMatch: MarkdownMatchAction?
  private var expression: NSRegularExpression?
  private var match: LocatedMatch?
  /// The last place `showMatch` was told.
  private var reported: CGRect?
  private var isReporting = false

  private var source: MarkdownSource?
  private(set) var document: MarkdownDocument?
  private var views: [Segment.ID: any SegmentView] = [:]
  private var bars: [PlatformView] = []
  private var shownRect = CGRect.null
  private var scrollObservation: NSKeyValueObservation?
  private weak var scrollView: PlatformScrollView?

  /// How far beyond the screen views are made, and how far away they are dropped again.
  private static let margin: CGFloat = 500
  private static let farMargin: CGFloat = 1500
  /// Used until SwiftUI proposes a width.
  private static let idealWidth: CGFloat = 320

  // MARK: Content

  func show(_ source: MarkdownSource) {
    if source == self.source { return }
    self.source = source
    if let document { document.show(source.input(width: document.width)) }
  }

  func size(for proposal: ProposedViewSize) -> CGSize {
    guard let source else { return .zero }
    // Stacks also ask how narrow or wide a view could be. Text takes any width, so that needs no
    // layout.
    guard let width = proposal.width, width > 1, width < 10_000 else {
      let width = proposal.width.map { $0 < 10_000 ? max(0, $0) : $0 }
      return CGSize(
        width: width ?? document?.width ?? Self.idealWidth, height: document?.height ?? 0)
    }
    if let document {
      if document.width != width { document.show(source.input(width: width), urgent: true) }
    } else {
      let input = source.input(width: width)
      let document = DocumentCache.shared.take(input) ?? MarkdownDocument()
      self.document = document
      document.onChange = { [weak self] in self?.documentChanged() }
      document.show(input)
    }
    layOutSegments()
    return CGSize(width: width, height: document?.height ?? 0)
  }

  private func documentChanged() {
    layOutSegments()
    onResize?()
  }

  /// Gives the document back when SwiftUI is done with the view.
  func close() {
    scrollObservation = nil
    for view in views.values { view.detach() }
    views = [:]
    // Another view may show the document next.
    showMatch = nil
    highlight = nil
    if let document, actions?.isKept != false { DocumentCache.shared.put(document) }
    document = nil
  }

  private var isHighlighted = false

  private func applyHighlight() {
    // Nearly all the time nobody searches, and a reply that grows comes here for every word.
    guard let document, expression != nil || isHighlighted else { return }
    isHighlighted = expression != nil
    match = highlight?.current.flatMap { current in
      expression.flatMap { document.match(current, of: $0) }
    }
    for text in document.segments.flatMap(\.texts) {
      let manager = text.block.layoutManager
      manager.highlight = expression
      manager.currentMatch = manager === match?.layoutManager ? match?.range : nil
    }
    reportMatch()
  }

  /// Says where the match is, once the layout or update it was found in is over.
  private func reportMatch() {
    guard match != nil, showMatch != nil, window != nil, !isReporting else { return }
    isReporting = true
    Task { @MainActor [weak self] in
      guard let self else { return }
      isReporting = false
      guard let match, window != nil else { return }
      let place = match.rect.offsetBy(dx: match.origin.x, dy: match.origin.y)
      if place == reported { return }
      reported = place
      showMatch?(place, self)
      // There is a view for it now that it is on screen.
      views[match.segment]?.reveal(match.rect)
    }
  }

  /// The text is drawn by views inside the text views.
  private func redrawAll() {
    func redraw(_ view: PlatformView) {
      #if canImport(UIKit)
        view.setNeedsDisplay()
      #else
        view.needsDisplay = true
      #endif
      for child in view.subviews { redraw(child) }
    }
    for view in views.values { redraw(view) }
  }

  // MARK: Views

  private func layOutSegments() {
    guard let document else { return }
    applyHighlight()
    let ids = Set(document.segments.map(\.id))
    for (id, view) in views where !ids.contains(id) {
      view.detach()
      views[id] = nil
    }
    shownRect = .null
    updateVisibleViews()
    layOutBars()
  }

  /// Makes the views the reader can see or soon will, and drops those far away.
  func updateVisibleViews() {
    guard let document, let visible = visibleArea else { return }
    // Nothing to do until the reader has moved a good part of the margin.
    if !shownRect.isNull, abs(shownRect.minY - visible.minY) < Self.margin / 3,
      abs(shownRect.height - visible.height) < 1
    {
      return
    }
    shownRect = visible
    let near = visible.insetBy(dx: 0, dy: -Self.margin)
    let far = visible.insetBy(dx: 0, dy: -Self.farMargin)
    for (index, segment) in document.segments.enumerated() {
      let top = document.offsets[index]
      let height = segment.height(width: document.width)
      let isText = if case .text = segment.content { true } else { false }
      let leading = isText ? 0 : segment.placement.leading
      let frame = CGRect(
        x: leading, y: top, width: max(0, document.width - leading), height: height)
      if frame.maxY < far.minY || frame.minY > far.maxY {
        views.removeValue(forKey: segment.id)?.detach()
      } else if let view = views[segment.id] {
        view.update(segment, frame: frame, visible: near)
      } else if frame.maxY >= near.minY, frame.minY <= near.maxY, actions != nil {
        let view = makeView(segment)
        views[segment.id] = view
        addSubview(view)
        view.update(segment, frame: frame, visible: near)
      }
    }
  }

  private func makeView(_ segment: Segment) -> any SegmentView {
    let open: @MainActor (MarkdownLink) -> Void = { [weak self] in self?.actions?.open($0) }
    switch segment.content {
    case .text(let block): return TextSegmentView(block, open: open)
    case .code(let block): return CodeSegmentView(block)
    case .table(let block): return TableSegmentView(block, open: open)
    case .image(let image):
      return ImageSegmentView(image) { [weak self] in self?.actions?.loadImage }
    case .rule: return RuleSegmentView()
    }
  }

  /// Text draws its own quote bars. Beside code, tables and images, and in the gaps between
  /// segments, they are drawn here.
  private func layOutBars() {
    guard let document else { return }
    var frames: [CGRect] = []
    for (index, segment) in document.segments.enumerated() where !segment.placement.bars.isEmpty {
      let top = document.offsets[index]
      let isText = if case .text = segment.content { true } else { false }
      for bar in segment.placement.bars {
        let start = bar.continues ? top - segment.placement.spacing : top
        let end = isText ? top : top + segment.height(width: document.width)
        guard end > start else { continue }
        frames.append(
          CGRect(x: bar.x, y: start, width: MarkdownLayoutManager.barWidth, height: end - start))
      }
    }
    while bars.count > frames.count { bars.removeLast().removeFromSuperview() }
    while bars.count < frames.count {
      let view = ColorView(.mdBlockquoteBorder)
      bars.append(view)
      addSubview(view)
    }
    for (view, frame) in zip(bars, frames) where view.frame != frame { view.frame = frame }
  }

  // MARK: Scrolling

  /// Stands in for the screen where there is none.
  var visibleAreaForTests: CGRect? { didSet { updateVisibleViews() } }

  /// The part of this view that is on screen, or all of it when nothing scrolls. Nil until the
  /// view is in a window.
  private var visibleArea: CGRect? {
    if let visibleAreaForTests { return visibleAreaForTests }
    guard window != nil else { return nil }
    guard let scrollView else {
      return CGRect(x: 0, y: 0, width: bounds.width, height: document?.height ?? 0)
    }
    #if canImport(UIKit)
      return convert(scrollView.bounds, from: scrollView)
    #else
      return convert(scrollView.contentView.bounds, from: scrollView.contentView)
    #endif
  }

  private func windowChanged() {
    scrollObservation = nil
    guard window != nil else { return }
    var view = superview
    while let candidate = view, !(candidate is PlatformScrollView) { view = candidate.superview }
    scrollView = view as? PlatformScrollView
    #if canImport(UIKit)
      scrollObservation = scrollView?.observe(\.contentOffset) { [weak self] _, _ in
        MainActor.assumeIsolated { self?.updateVisibleViews() }
      }
    #else
      scrollObservation = scrollView?.contentView.observe(\.bounds) { [weak self] _, _ in
        MainActor.assumeIsolated { self?.updateVisibleViews() }
      }
    #endif
    shownRect = .null
    updateVisibleViews()
    reported = nil
    reportMatch()
  }

  #if canImport(UIKit)
    override func didMoveToWindow() {
      super.didMoveToWindow()
      windowChanged()
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      updateVisibleViews()
    }
  #else
    override var isFlipped: Bool { true }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      windowChanged()
    }

    override func layout() {
      super.layout()
      updateVisibleViews()
    }
  #endif
}

/// The view of one segment.
@MainActor
protocol SegmentView: PlatformView {
  /// Shows the segment's current state. `visible` is what is on or near the screen, in the
  /// container's coordinates.
  func update(_ segment: Segment, frame: CGRect, visible: CGRect)
  /// Takes the view off the screen for good.
  func detach()
  /// Scrolls sideways to a rectangle of what scrolls there.
  func reveal(_ rect: CGRect)
}

extension SegmentView {
  func reveal(_ rect: CGRect) {}
  func detach() { removeFromSuperview() }
}

extension PlatformView {
  /// Only when it changed: setting a frame is not free, even to the same value.
  func move(to frame: CGRect) {
    if self.frame != frame { self.frame = frame }
  }
}

/// A plain rectangle in one of the theme's colors.
final class ColorView: PlatformView {
  private let color: RycoPlatformColor

  init(_ token: RycoColorToken) {
    color = token.sharedColor
    super.init(frame: .zero)
    #if canImport(UIKit)
      backgroundColor = color
      isUserInteractionEnabled = false
    #endif
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  #if canImport(AppKit) && !canImport(UIKit)
    override func draw(_ rect: NSRect) {
      color.setFill()
      bounds.fill(using: .sourceOver)
    }
  #endif
}
