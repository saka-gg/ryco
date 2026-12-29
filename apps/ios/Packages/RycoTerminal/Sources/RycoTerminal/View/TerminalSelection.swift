#if canImport(UIKit)
  import UIKit

  /// One end of a selection: a small knob in a place a finger can hit.
  final class TerminalSelectionHandle: UIView {
    static let side: CGFloat = 44
    private let knob = CALayer()

    init() {
      super.init(frame: CGRect(x: 0, y: 0, width: Self.side, height: Self.side))
      knob.frame = CGRect(x: Self.side / 2 - 6, y: Self.side / 2 - 6, width: 12, height: 12)
      knob.cornerRadius = 6
      knob.backgroundColor = UIColor.white.cgColor
      knob.shadowOpacity = 0.4
      knob.shadowRadius = 2
      knob.shadowOffset = .zero
      layer.addSublayer(knob)
      layer.zPosition = 2
      isHidden = true
      isAccessibilityElement = false
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
  }

  /// Copying: hold a finger on a word, draw over more, or move the ends.
  extension TerminalScreenView: @MainActor UIEditMenuInteractionDelegate, UIGestureRecognizerDelegate {
    func setUpSelection() {
      addInteraction(editMenu)
      let hold = UILongPressGestureRecognizer(target: self, action: #selector(holdWord))
      hold.minimumPressDuration = 0.35
      addGestureRecognizer(hold)
      for handle in [handles.start, handles.end] {
        addSubview(handle)
        let pan = UIPanGestureRecognizer(target: self, action: #selector(moveEnd))
        pan.delegate = self
        handle.addGestureRecognizer(pan)
      }
    }

    public func gestureRecognizer(
      _ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool { gesture.view is TerminalSelectionHandle && other === panGestureRecognizer }

    /// The character under a point, also past the end of its line.
    func position(at point: CGPoint) -> TerminalPosition {
      guard let picture else { return TerminalPosition(line: 0, column: 0) }
      let line = Int(((point.y - Self.margin.top) / metrics.lineHeight).rounded(.down))
      let column = Int(((point.x - Self.margin.left) / metrics.cellWidth).rounded(.down))
      return TerminalPosition(
        line: picture.trimmedCount + min(max(0, line), max(0, picture.lineCount - 1)),
        column: min(max(0, column), picture.columns - 1))
    }

    @objc private func holdWord(_ gesture: UILongPressGestureRecognizer) {
      let point = gesture.location(in: self)
      switch gesture.state {
      case .began:
        guard let picture, let word = picture.word(at: position(at: point)) else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        let isEmpty = picture.text(in: word).allSatisfy(\.isWhitespace)
        anchor = isEmpty ? word.lowerBound..<word.lowerBound : word
        selection = isEmpty ? nil : word
      case .changed: drag(to: point)
      case .ended:
        endDrag()
        showMenu(at: point)
      default: endDrag()
      }
    }

    @objc private func moveEnd(_ gesture: UIPanGestureRecognizer) {
      let point = gesture.location(in: self)
      switch gesture.state {
      case .began:
        guard let selection else { return }
        let fixed = gesture.view === handles.start ? selection.upperBound : selection.lowerBound
        anchor = fixed..<fixed
        editMenu.dismissMenu()
      case .changed: drag(to: CGPoint(x: point.x, y: point.y - TerminalSelectionHandle.side / 2))
      case .ended:
        endDrag()
        showMenu(at: point)
      default: endDrag()
      }
    }

    private func drag(to point: CGPoint) {
      extend(to: point)
      // Beside the content, not in it: the content moves under the finger.
      selectionFinger = CGPoint(x: point.x, y: point.y - bounds.minY)
      guard edgeScroll == nil else { return }
      edgeScroll = Task { [weak self] in
        while !Task.isCancelled {
          try? await Task.sleep(for: .milliseconds(40))
          guard !Task.isCancelled, let self, let finger = selectionFinger else { return }
          scrollAtEdge(finger)
        }
      }
    }

    private func scrollAtEdge(_ finger: CGPoint) {
      let edge: CGFloat = 32
      let end = max(0, contentSize.height - bounds.height)
      let step: CGFloat =
        finger.y < edge ? -metrics.lineHeight : finger.y > bounds.height - edge ? metrics.lineHeight : 0
      let target = min(max(0, contentOffset.y + step), end)
      guard step != 0, isScrollEnabled, target != contentOffset.y else { return }
      stopFollowing(at: target)
      extend(to: CGPoint(x: finger.x, y: finger.y + bounds.minY))
    }

    private func extend(to point: CGPoint) {
      guard let anchor, let picture else { return }
      let place = position(at: point)
      // The character under the finger belongs to it, on whichever side it is.
      var after = place
      after.column = min(picture.columns, place.column + 1)
      selection =
        place < anchor.lowerBound
        ? place..<anchor.upperBound : anchor.lowerBound..<max(anchor.upperBound, after)
    }

    private func endDrag() {
      edgeScroll?.cancel()
      edgeScroll = nil
      selectionFinger = nil
      anchor = nil
    }

    private func showMenu(at point: CGPoint) {
      editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
    }

    public func editMenuInteraction(
      _ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
      suggestedActions: [UIMenuElement]
    ) -> UIMenu? {
      var actions: [UIMenuElement] = []
      if selection != nil {
        actions.append(UIAction(title: texts.copy) { [weak self] _ in self?.copySelection() })
      }
      actions.append(
        UIAction(title: texts.selectAll) { [weak self] _ in
          self?.selectEverything()
        })
      return UIMenu(children: actions)
    }

    public func editMenuInteraction(
      _ interaction: UIEditMenuInteraction,
      targetRectFor configuration: UIEditMenuConfiguration
    ) -> CGRect {
      guard let rect = selectionRects().first else {
        return CGRect(origin: configuration.sourcePoint, size: .zero)
      }
      return rect.intersection(bounds.insetBy(dx: 0, dy: 40))
    }

    private func copySelection() {
      guard let picture, let selection else { return }
      onCopy(picture.text(in: selection))
      self.selection = nil
    }

    private func selectEverything() {
      guard let picture else { return }
      let lines = picture.lineRange
      var last = lines.upperBound - 1
      while last > lines.lowerBound, picture.line(last - picture.trimmedCount).trimmedLength == 0 {
        last -= 1
      }
      selection =
        TerminalPosition(line: lines.lowerBound, column: 0)..<TerminalPosition(
          line: last, column: picture.columns)
      // Once the menu that asked for it is gone.
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        showMenu(at: CGPoint(x: bounds.midX, y: bounds.midY))
      }
    }

    /// What is selected, as far as it is on screen, line by line.
    private func selectionRects() -> [CGRect] {
      guard let picture, let selection else { return [] }
      let first = max(selection.lowerBound.line, visibleLines.lowerBound)
      let last = min(selection.upperBound.line, visibleLines.upperBound - 1)
      guard first <= last else { return [] }
      return (first...last).map { line in
        let start = line == selection.lowerBound.line ? selection.lowerBound.column : 0
        let end = line == selection.upperBound.line ? selection.upperBound.column : picture.columns
        return CGRect(
          x: Self.margin.left + CGFloat(start) * metrics.cellWidth, y: top(ofLine: line, picture),
          width: CGFloat(max(0, end - start)) * metrics.cellWidth, height: metrics.lineHeight)
      }
    }

    private func top(ofLine line: Int, _ picture: TerminalEmulator) -> CGFloat {
      Self.margin.top + CGFloat(line - picture.trimmedCount) * metrics.lineHeight
    }

    func placeSelection() {
      let path = CGMutablePath()
      for rect in selectionRects() { path.addRect(rect) }
      selectionLayer.path = path
      for handle in [handles.start, handles.end] { handle.isHidden = selection == nil }
      guard let picture, let selection else { return }
      let (start, end) = (selection.lowerBound, selection.upperBound)
      handles.start.center = CGPoint(
        x: Self.margin.left + CGFloat(start.column) * metrics.cellWidth, y: top(ofLine: start.line, picture))
      handles.end.center = CGPoint(
        x: Self.margin.left + CGFloat(end.column) * metrics.cellWidth,
        y: top(ofLine: end.line, picture) + metrics.lineHeight)
    }
  }
#endif
