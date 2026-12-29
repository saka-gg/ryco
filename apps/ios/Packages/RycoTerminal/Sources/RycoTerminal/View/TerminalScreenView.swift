#if canImport(UIKit)
  import UIKit

  /// A terminal's screen and history. It shows the end and stays there while output comes, until
  /// the person scrolls up; then what they read stays in place.
  @MainActor public final class TerminalScreenView: UIScrollView {
    public struct Texts: Equatable, Sendable {
      public var output: String
      public var noOutput: String
      public var copy: String
      public var selectAll: String
      public var input: String
      public var secretInput: String

      public init(
        output: String, noOutput: String, copy: String, selectAll: String, input: String,
        secretInput: String
      ) {
        self.output = output
        self.noOutput = noOutput
        self.copy = copy
        self.selectAll = selectAll
        self.input = input
        self.secretInput = secretInput
      }
    }

    /// How many characters fit, whenever that changes.
    public var onGrid: (_ columns: Int, _ rows: Int) -> Void = { _, _ in }
    /// Text from the keyboard, not yet with the modifiers of the key bar.
    public var onText: (String) -> Void = { _ in }
    public var onKey: (TerminalKey, TerminalModifiers) -> Void = { _, _ in }
    /// Bytes for the program as they are: a finger that scrolls it, a keyboard's Control.
    public var onInput: (String) -> Void = { _ in }
    public var onPaste: () -> Void = {}
    public var onCopy: (String) -> Void = { _ in }
    public var onFollowChange: (Bool) -> Void = { _ in }
    public var onKeyboardChange: (Bool) -> Void = { _ in }
    /// The size of the letters after a pinch.
    public var onFontSize: (CGFloat) -> Void = { _ in }

    public var texts: Texts {
      didSet { if texts != oldValue { describeInput() } }
    }
    public var selectionColor = UIColor.systemBlue.withAlphaComponent(0.4) {
      didSet { selectionLayer.fillColor = selectionColor.cgColor }
    }
    public var fontSizes: ClosedRange<CGFloat> = 6...14

    /// The size of the letters. A pinch shows its own until it ends.
    public var fontSize: CGFloat {
      didSet { if fontSize != oldValue, pinchStart == nil { useFont(fontSize) } }
    }

    public var allowsInput: Bool {
      get { keys.allowsInput }
      set { keys.allowsInput = newValue }
    }
    public var isSecret: Bool {
      get { keys.isSecureTextEntry }
      set {
        keys.isSecureTextEntry = newValue
        describeInput()
      }
    }

    public private(set) var isFollowing = true {
      didSet { if isFollowing != oldValue { onFollowChange(isFollowing) } }
    }

    private(set) var picture: TerminalEmulator?
    private(set) var metrics: TerminalMetrics
    private var painter: TerminalPainter
    private var grid = (columns: 0, rows: 0)
    /// By line number, as far as they are on screen.
    private var rows: [Int: TerminalRowLayer] = [:]
    private var spare: [TerminalRowLayer] = []
    private let keys = TerminalKeyInput()
    private var pinchStart: CGFloat?

    var selection: Range<TerminalPosition>? {
      didSet { if selection != oldValue { setNeedsLayout() } }
    }
    let selectionLayer = CAShapeLayer()
    let handles = (start: TerminalSelectionHandle(), end: TerminalSelectionHandle())
    /// What the first touch of a selection took, which it never lets go.
    var anchor: Range<TerminalPosition>?
    var selectionFinger: CGPoint?
    var edgeScroll: Task<Void, Never>?
    lazy var editMenu = UIEditMenuInteraction(delegate: self)

    private lazy var programPan = UIPanGestureRecognizer(target: self, action: #selector(scrollProgram))
    private var programScroll: CGFloat = 0

    static let margin = UIEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)

    public init(fontSize: CGFloat, texts: Texts) {
      self.fontSize = fontSize
      self.texts = texts
      metrics = TerminalMetrics(fontSize: fontSize, scale: UITraitCollection.current.displayScale)
      painter = TerminalPainter(metrics)
      super.init(frame: .zero)
      delegate = self
      alwaysBounceVertical = true
      showsHorizontalScrollIndicator = false
      contentInsetAdjustmentBehavior = .never
      indicatorStyle = .white
      scrollsToTop = true
      // The key bar is under a finger that scrolls; the keyboard goes by its own button.
      keyboardDismissMode = .none

      keys.onText = { [weak self] in
        self?.followEnd()
        self?.onText($0)
      }
      keys.onKey = { [weak self] key, modifiers in
        self?.followEnd()
        self?.onKey(key, modifiers)
      }
      keys.onInput = { [weak self] in
        self?.followEnd()
        self?.onInput($0)
      }
      keys.onPaste = { [weak self] in self?.onPaste() }
      keys.onFocusChange = { [weak self] in
        self?.setNeedsLayout()
        self?.onKeyboardChange($0)
      }
      selectionLayer.fillColor = selectionColor.cgColor
      selectionLayer.zPosition = 1
      selectionLayer.actions = ["path": NSNull(), "hidden": NSNull()]
      layer.addSublayer(selectionLayer)
      setUpSelection()

      addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tap)))
      addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinch)))
      programPan.maximumNumberOfTouches = 1
      programPan.isEnabled = false
      addGestureRecognizer(programPan)

      registerForTraitChanges([UITraitDisplayScale.self]) { (view: Self, _) in
        view.useFont(view.metrics.fontSize)
      }
      isAccessibilityElement = true
      accessibilityTraits = .updatesFrequently
      describeInput()
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    // MARK: What is shown

    /// The newest screen. Nil shows none, as for a terminal that is still being read.
    public func show(_ picture: TerminalEmulator?) {
      let old = self.picture
      self.picture = picture
      guard let picture else {
        selection = nil
        return setNeedsLayout()
      }
      backgroundColor = UIColor(cgColor: painter.color(picture.palette[.background]))
      let scrolls = picture.scrollsItself && allowsInput
      if isScrollEnabled == scrolls { isScrollEnabled = !scrolls }
      programPan.isEnabled = scrolls
      if let old {
        if old.identity != picture.identity || old.layout != picture.layout
          || old.isAlternate != picture.isAlternate
        {
          // The numbers mean other lines now.
          selection = nil
          anchor = nil
        } else if !isFollowing {
          // Lines left at the top; what is being read stays where it is.
          let gone = CGFloat(picture.trimmedCount - old.trimmedCount) * metrics.lineHeight
          bounds.origin.y = max(0, bounds.origin.y - gone)
        }
      }
      fitContent()
      // There may be less than before.
      if !isFollowing, !isTracking, !isDecelerating, bounds.origin.y >= endOffset { followEnd() }
      setNeedsLayout()
    }

    /// Starts at the end, as another terminal does.
    public func followEnd() {
      isFollowing = true
      bounds.origin.y = endOffset
      setNeedsLayout()
    }

    /// The same, for a button: with the way there in sight.
    public func scrollToEnd() {
      let isFar = endOffset - contentOffset.y > 3 * bounds.height
      setContentOffset(
        CGPoint(x: 0, y: endOffset), animated: !isFar && !UIAccessibility.isReduceMotionEnabled)
      isFollowing = true
    }

    /// Reading goes on elsewhere, as when a selection is drawn past the edge.
    func stopFollowing(at offset: CGFloat) {
      isFollowing = false
      bounds.origin.y = offset
      setNeedsLayout()
    }

    private var endOffset: CGFloat { max(0, contentSize.height - bounds.height) }

    private func fitContent() {
      let lines = CGFloat(picture?.lineCount ?? 0) * metrics.lineHeight
      let size = CGSize(width: bounds.width, height: lines + Self.margin.top + Self.margin.bottom)
      if contentSize != size { contentSize = size }
      if isFollowing, !isTracking, !isDragging { bounds.origin.y = endOffset }
    }

    private func useFont(_ size: CGFloat) {
      let wasAt =
        picture.map { _ in (contentOffset.y - Self.margin.top) / metrics.lineHeight } ?? 0
      metrics = TerminalMetrics(fontSize: size, scale: traitCollection.displayScale)
      painter = TerminalPainter(metrics)
      fitContent()
      if !isFollowing { bounds.origin.y = min(endOffset, wasAt * metrics.lineHeight) }
      setNeedsLayout()
    }

    private func measureGrid() {
      guard bounds.width > 40, bounds.height > 20, pinchStart == nil else { return }
      let room = bounds.inset(by: Self.margin).size
      let grid = metrics.grid(in: room)
      guard grid != self.grid else { return }
      self.grid = grid
      onGrid(grid.columns, grid.rows)
    }

    public override func layoutSubviews() {
      super.layoutSubviews()
      if contentSize.width != bounds.width { fitContent() }
      if isFollowing, !isTracking, !isDragging, !isDecelerating, bounds.origin.y != endOffset,
        layer.animation(forKey: "bounds") == nil, knownHeight != bounds.height
      {
        // The keyboard came or went.
        bounds.origin.y = endOffset
      }
      knownHeight = bounds.height
      measureGrid()
      placeRows()
      placeSelection()
    }
    private var knownHeight: CGFloat = 0

    /// The lines on screen, by their numbers.
    var visibleLines: Range<Int> {
      guard let picture, picture.lineCount > 0 else { return 0..<0 }
      let top = (bounds.minY - Self.margin.top) / metrics.lineHeight
      let bottom = (bounds.maxY - Self.margin.top) / metrics.lineHeight
      let first = min(max(0, Int(top.rounded(.down))), picture.lineCount)
      let last = min(max(first, Int(bottom.rounded(.up))), picture.lineCount)
      return first + picture.trimmedCount..<last + picture.trimmedCount
    }

    private func placeRows() {
      let visible = visibleLines
      for (number, row) in rows where !visible.contains(number) {
        row.isHidden = true
        spare.append(row)
        rows[number] = nil
      }
      guard let picture else { return }
      let width = bounds.width - Self.margin.left
      let cursor = picture.isCursorVisible ? picture.cursorLine + picture.trimmedCount : -1
      for number in visible {
        let row = rows[number] ?? newRow()
        rows[number] = row
        row.frame = CGRect(
          x: Self.margin.left,
          y: Self.margin.top + CGFloat(number - picture.trimmedCount) * metrics.lineHeight,
          width: width, height: metrics.lineHeight)
        let mark =
          number == cursor
          ? TerminalCursorMark(
            column: picture.cursorColumn, shape: picture.cursorShape ?? .block,
            isFilled: keys.isFirstResponder) : nil
        row.show(
          .init(
            line: picture.line(number - picture.trimmedCount), palette: picture.palette,
            cursor: mark),
          with: painter)
      }
      placeKeys(picture)
    }

    /// Over the caret's line, which is where somebody who cannot see it looks for what they type.
    private func placeKeys(_ picture: TerminalEmulator) {
      guard let container = superview, keys.superview === container else { return }
      let line = CGRect(
        x: Self.margin.left, y: Self.margin.top + CGFloat(picture.cursorLine) * metrics.lineHeight,
        width: bounds.width - Self.margin.left - Self.margin.right, height: metrics.lineHeight)
      keys.frame = convert(line, to: container).intersection(container.bounds)
    }

    private func newRow() -> TerminalRowLayer {
      if let row = spare.popLast() {
        row.isHidden = false
        return row
      }
      let row = TerminalRowLayer()
      row.contentsScale = traitCollection.displayScale
      row.isOpaque = true
      layer.insertSublayer(row, at: 0)
      return row
    }

    // MARK: What the program wants to hear

    public func input(_ key: TerminalKey, _ modifiers: TerminalModifiers) -> String {
      picture?.input(key, modifiers) ?? ""
    }
    /// What it hears when the keyboard types into it, and when no longer.
    public func focusInput(_ isFocused: Bool) -> String { picture?.input(focused: isFocused) ?? "" }
    public var takesPasteAsOne: Bool { picture?.modes.bracketedPaste ?? false }
    public var wholeText: String { picture?.wholeText ?? "" }

    // MARK: Fingers

    public var isKeyboardShown: Bool { keys.isFirstResponder }

    /// Puts the screen into a view, and what takes the typing beside it: inside the screen, which is
    /// one element, nothing that reads it aloud would find that.
    public func fill(_ container: UIView) {
      frame = container.bounds
      autoresizingMask = [.flexibleWidth, .flexibleHeight]
      container.addSubview(self)
      container.addSubview(keys)
      container.accessibilityElements = [self, keys]
    }

    @discardableResult public func showKeyboard() -> Bool { keys.becomeFirstResponder() }
    public func hideKeyboard() { _ = keys.resignFirstResponder() }

    @objc private func tap() {
      if selection != nil { return selection = nil }
      guard allowsInput else { return }
      if !isKeyboardShown { showKeyboard() }
      followEnd()
    }

    @objc private func pinch(_ gesture: UIPinchGestureRecognizer) {
      switch gesture.state {
      case .began: pinchStart = metrics.fontSize
      case .changed:
        guard let pinchStart else { return }
        let size = min(max(pinchStart * gesture.scale, fontSizes.lowerBound), fontSizes.upperBound)
        let step = (size * 2).rounded() / 2
        if step != metrics.fontSize {
          UISelectionFeedbackGenerator().selectionChanged()
          useFont(step)
        }
      default:
        guard pinchStart != nil else { return }
        pinchStart = nil
        if metrics.fontSize != fontSize {
          fontSize = metrics.fontSize
          onFontSize(metrics.fontSize)
        }
        setNeedsLayout()
      }
    }

    /// The program has the whole screen: a finger turns its wheel.
    @objc private func scrollProgram(_ gesture: UIPanGestureRecognizer) {
      guard let picture else { return }
      if gesture.state == .began { programScroll = 0 }
      programScroll -= gesture.translation(in: self).y
      gesture.setTranslation(.zero, in: self)
      let lines = Int(programScroll / metrics.lineHeight)
      guard lines != 0 else { return }
      programScroll -= CGFloat(lines) * metrics.lineHeight
      let place = position(at: gesture.location(in: self))
      onInput(
        picture.input(
          scrolling: lines, column: place.column,
          row: place.line - picture.trimmedCount - picture.screenStart))
    }

    // MARK: Read aloud

    private func describeInput() {
      accessibilityLabel = texts.output
      keys.accessibilityLabel = isSecret ? texts.secretInput : texts.input
      keys.accessibilityIdentifier = "terminal.input"
    }

    /// The lines on screen that say something.
    private var spokenLines: [Int] {
      guard let picture else { return [] }
      return visibleLines.filter { picture.line($0 - picture.trimmedCount).trimmedLength > 0 }
    }

    private func text(ofLine number: Int) -> String {
      guard let picture else { return "" }
      return picture.line(number - picture.trimmedCount).text()
    }

    public override var accessibilityValue: String? {
      get {
        let lines = spokenLines
        return lines.isEmpty ? texts.noOutput : lines.map(text).joined(separator: "\n")
      }
      set {}
    }

    public override func accessibilityActivate() -> Bool {
      tap()
      return allowsInput
    }
  }

  extension TerminalScreenView: UIAccessibilityReadingContent {
    public func accessibilityLineNumber(for point: CGPoint) -> Int {
      let line = position(at: convert(point, from: nil)).line
      return spokenLines.lastIndex { $0 <= line } ?? NSNotFound
    }

    public func accessibilityContent(forLineNumber lineNumber: Int) -> String? {
      let lines = spokenLines
      return lines.indices.contains(lineNumber) ? text(ofLine: lines[lineNumber]) : nil
    }

    public func accessibilityFrame(forLineNumber lineNumber: Int) -> CGRect {
      let lines = spokenLines
      guard lines.indices.contains(lineNumber), let row = rows[lines[lineNumber]] else {
        return .zero
      }
      return UIAccessibility.convertToScreenCoordinates(row.frame, in: self)
    }

    public func accessibilityPageContent() -> String? { accessibilityValue }
  }

  extension TerminalScreenView: UIScrollViewDelegate {
    public func scrollViewDidScroll(_ scrollView: UIScrollView) {
      guard isTracking || isDragging || isDecelerating else { return }
      // Nothing to scroll is not the past, however far a finger pulls it.
      isFollowing = endOffset == 0 || contentOffset.y >= endOffset - metrics.lineHeight / 2
    }

    public func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { fitContent() }
    public func scrollViewDidEndDragging(
      _ scrollView: UIScrollView, willDecelerate decelerate: Bool
    ) { if !decelerate { fitContent() } }

    public func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
      guard endOffset > 0 else { return false }
      isFollowing = false
      return true
    }
  }
#endif
