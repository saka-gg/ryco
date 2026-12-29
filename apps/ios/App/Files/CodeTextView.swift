import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI
import UIKit

/// Lets the screen's menu reach the text on screen.
@MainActor final class CodeTextControl {
  fileprivate weak var textView: UITextView?

  /// The system's find bar, with its count and its next and previous.
  func find() { textView?.findInteraction?.presentFindNavigator(showingReplace: false) }
}

/// The text of a file: line numbers that stay in place, selectable text, colors that arrive after
/// it. Without wrapping, long lines scroll sideways.
struct CodeTextView: UIViewRepresentable {
  let pages: [FilesPage]
  let language: String?
  let lineCount: Int
  let wraps: Bool
  /// The line to open at, from 1.
  let line: Int?
  let control: CodeTextControl

  @Environment(\.rycoTypography) private var typography

  func makeUIView(context: Context) -> CodeCanvas {
    let canvas = CodeCanvas()
    control.textView = canvas.textView
    return canvas
  }

  func updateUIView(_ canvas: CodeCanvas, context: Context) {
    control.textView = canvas.textView
    canvas.show(
      .init(
        pages: pages, language: language, lineCount: lineCount, wraps: wraps, line: line,
        surface: typography.codeSurface))
  }
}

final class CodeCanvas: UIView, UITextViewDelegate {
  struct Content: Equatable {
    var pages: [FilesPage]
    var language: String?
    var lineCount: Int
    var wraps: Bool
    var line: Int?
    var surface: RycoCodeSurface
  }

  private static let widest: CGFloat = 16_000

  let textView = CodeInnerTextView(usingTextLayoutManager: true)
  private let sideways = UIScrollView()
  private let gutter = LineNumberView()
  private var content: Content?
  private var lines = BrokenLines("")
  /// Where each line begins, in UTF-16 units.
  private var lineStarts: [Int] { lines.lineStarts }
  private var longestLine = 0
  private var characterWidth: CGFloat = 0
  private var coloring: Task<Void, Never>?
  private var lineToShow: Int?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    sideways.showsVerticalScrollIndicator = false
    sideways.alwaysBounceVertical = false
    sideways.isDirectionalLockEnabled = true
    sideways.contentInsetAdjustmentBehavior = .never
    textView.isEditable = false
    textView.isFindInteractionEnabled = true
    textView.backgroundColor = .clear
    textView.contentInsetAdjustmentBehavior = .never
    textView.alwaysBounceVertical = true
    textView.dataDetectorTypes = []
    textView.textContainer.lineFragmentPadding = 0
    textView.accessibilityIdentifier = "files.text"
    textView.delegate = self
    textView.sideways = sideways
    textView.didLayOut = { [weak self] in self?.gutter.setNeedsDisplay() }
    gutter.canvas = self
    gutter.isUserInteractionEnabled = false
    gutter.isAccessibilityElement = false
    addSubview(sideways)
    sideways.addSubview(textView)
    addSubview(gutter)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  deinit { coloring?.cancel() }

  func show(_ next: Content) {
    guard next != content else { return }
    let previous = content
    content = next
    if previous?.pages != next.pages || previous?.surface != next.surface
      || previous?.language != next.language
    {
      setText(next)
    }
    if previous?.line != next.line { lineToShow = next.line }
    gutter.surface = next.surface
    setNeedsLayout()
  }

  // MARK: Text

  private func setText(_ content: Content) {
    lines = BrokenLines(content.pages.map(\.text).joined(separator: "\n"))
    let text = lines.text
    textView.lines = lines
    let font = UIFont.monospacedSystemFont(ofSize: content.surface.fontSize, weight: .regular)
    characterWidth = ("0" as NSString).size(withAttributes: [.font: font]).width
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = content.surface.rowHeight
    paragraph.maximumLineHeight = content.surface.rowHeight
    paragraph.lineBreakMode = .byCharWrapping
    paragraph.defaultTabInterval = characterWidth * 4
    paragraph.tabStops = []

    longestLine = 0
    var width = 0
    for next in text.utf16 {
      if next == 10 {
        longestLine = max(longestLine, width)
        width = 0
      } else {
        // Tabs take up to four, and characters beyond Latin up to two places.
        width += next == 9 ? 4 : next < 0x1100 ? 1 : 2
      }
    }
    longestLine = max(longestLine, width)

    let offset = textView.contentOffset
    textView.attributedText = NSAttributedString(
      string: text,
      attributes: [
        .font: font, .paragraphStyle: paragraph,
        .foregroundColor: RycoColorToken.mdCodeText.platformColor,
        // Centers the text in its taller line.
        .baselineOffset: max(0, (content.surface.rowHeight - font.lineHeight) / 2),
      ])
    textView.contentOffset = offset
    if let line = content.line { mark(line: line) }
    color(text, content.language)
  }

  private func color(_ text: String, _ language: String?) {
    coloring?.cancel()
    guard let language else { return }
    coloring = Task { [weak self] in
      for await runs in RycoCodeColors.runs(in: text, language: language) {
        guard !Task.isCancelled, let storage = self?.textView.textStorage else { return }
        storage.beginEditing()
        for run in runs where run.range.upperBound <= storage.length {
          storage.addAttribute(.foregroundColor, value: run.color, range: run.range)
        }
        storage.endEditing()
      }
    }
  }

  // MARK: Layout

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let content, bounds.width > 0 else { return }
    let surface = content.surface
    let digits = max(2, String(content.lineCount).count)
    let gutterWidth = max(
      surface.gutterWidth, CGFloat(digits) * surface.lineNumberFontSize * 0.65 + 20)
    let room = bounds.width - gutterWidth
    gutter.frame = CGRect(x: 0, y: 0, width: gutterWidth, height: bounds.height)
    sideways.frame = CGRect(x: gutterWidth, y: 0, width: room, height: bounds.height)
    let needed = CGFloat(longestLine) * characterWidth + surface.codePadding * 2 + 16
    // A view cannot draw any width: a minified file's lines wrap all the same.
    let wraps = content.wraps || !lines.cuts.isEmpty || needed > Self.widest
    let width = wraps ? room : max(room, needed)
    sideways.contentSize = CGSize(width: width, height: bounds.height)
    sideways.alwaysBounceHorizontal = width > room
    let frame = CGRect(x: 0, y: 0, width: width, height: bounds.height)
    if textView.frame != frame { textView.frame = frame }
    if wraps { sideways.contentOffset.x = 0 }
    // The last lines end above the home indicator, and the find bar and keyboard.
    let inset = UIEdgeInsets(
      top: 8, left: surface.codePadding, bottom: 24 + safeAreaInsets.bottom,
      right: surface.codePadding)
    if textView.textContainerInset != inset { textView.textContainerInset = inset }
    textView.showsVerticalScrollIndicator = wraps
    gutter.setNeedsDisplay()
    if let line = lineToShow {
      lineToShow = nil
      DispatchQueue.main.async { [weak self] in self?.scroll(toLine: line) }
    }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }

  private func mark(line: Int) {
    guard line > 0, line <= lineStarts.count else { return }
    let start = lineStarts[line - 1]
    let end = line < lineStarts.count ? lineStarts[line] : textView.textStorage.length
    textView.textStorage.addAttribute(
      .backgroundColor, value: RycoColorToken.subtleStrong.platformColor,
      range: NSRange(location: start, length: end - start))
  }

  private func scroll(toLine line: Int) {
    guard line > 0, line <= lineStarts.count, let layout = textView.textLayoutManager,
      let manager = layout.textContentManager,
      let start = manager.location(manager.documentRange.location, offsetBy: lineStarts[line - 1]),
      let range = NSTextRange(location: manager.documentRange.location, end: start)
    else { return }
    layout.ensureLayout(for: range)
    guard let fragment = layout.textLayoutFragment(for: start) else { return }
    textView.layoutIfNeeded()
    let y = fragment.layoutFragmentFrame.minY + textView.textContainerInset.top
    let last = max(0, textView.contentSize.height - bounds.height)
    textView.contentOffset.y = min(last, max(0, y - bounds.height / 3))
    gutter.setNeedsDisplay()
  }

  // MARK: Line numbers

  func scrollViewDidScroll(_ scrollView: UIScrollView) { gutter.setNeedsDisplay() }

  /// The first row of each line on screen: its number, where it starts and how high it is.
  fileprivate func visibleLines(_ body: (_ number: Int, _ y: CGFloat) -> Void) {
    guard let layout = textView.textLayoutManager, let manager = layout.textContentManager,
      let start = layout.textViewportLayoutController.viewportRange?.location
    else { return }
    let top = textView.textContainerInset.top - textView.contentOffset.y
    layout.enumerateTextLayoutFragments(from: start, options: [.ensuresLayout]) { fragment in
      let y = fragment.layoutFragmentFrame.minY + top
      guard y < bounds.height else { return false }
      let offset = manager.offset(
        from: manager.documentRange.location, to: fragment.rangeInElement.location)
      if let index = lineIndex(startingAt: offset) { body(index + 1, y) }
      return true
    }
  }

  /// nil for a break inside a line: a cut, or one that some control characters make.
  private func lineIndex(startingAt offset: Int) -> Int? {
    var (low, high) = (0, lineStarts.count - 1)
    while low <= high {
      let middle = (low + high) / 2
      if lineStarts[middle] == offset { return middle }
      if lineStarts[middle] < offset { low = middle + 1 } else { high = middle - 1 }
    }
    return nil
  }
}

final class CodeInnerTextView: UITextView {
  /// The most text, in UTF-16 units, that assistive technology gets in paragraphs.
  private static let longestInParagraphs = 20_000

  var lines: BrokenLines?
  weak var sideways: UIScrollView?
  var didLayOut: (() -> Void)?

  /// The system compares the attributes of every paragraph to list them, which holds the main
  /// thread for minutes in a file of thousands of colored lines. A long text stays one element,
  /// which VoiceOver reads by line all the same.
  override var accessibilityElements: [Any]? {
    get { textStorage.length > Self.longestInParagraphs ? nil : super.accessibilityElements }
    set { super.accessibilityElements = newValue }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    didLayOut?()
  }

  /// The cuts in long lines are not the file's.
  override func copy(_ sender: Any?) {
    guard let lines, !lines.cuts.isEmpty else { return super.copy(sender) }
    UIPasteboard.general.string = lines.original(in: selectedRange)
  }

  /// Find goes to a match; one far to the right needs the outer view as well.
  override func scrollRangeToVisible(_ range: NSRange) {
    super.scrollRangeToVisible(range)
    guard let sideways, sideways.contentSize.width > sideways.bounds.width,
      let start = position(from: beginningOfDocument, offset: range.location),
      let end = position(from: start, offset: range.length),
      let found = textRange(from: start, to: end)
    else { return }
    let rect = firstRect(for: found)
    guard rect.minX.isFinite, rect.width.isFinite else { return }
    sideways.scrollRectToVisible(
      CGRect(x: rect.minX - 24, y: 0, width: rect.width + 48, height: 1), animated: true)
  }
}

private final class LineNumberView: UIView {
  weak var canvas: CodeCanvas?
  var surface: RycoCodeSurface? { didSet { setNeedsDisplay() } }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    contentMode = .redraw
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: LineNumberView, _) in
      view.setNeedsDisplay()
    }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  override func draw(_ rect: CGRect) {
    guard let canvas, let surface else { return }
    let font = UIFont.monospacedDigitSystemFont(
      ofSize: surface.lineNumberFontSize, weight: .regular)
    let attributes: [NSAttributedString.Key: Any] = [
      .font: font, .foregroundColor: RycoColorToken.foregroundTertiary.platformColor,
    ]
    canvas.visibleLines { number, y in
      let text = "\(number)" as NSString
      let size = text.size(withAttributes: attributes)
      text.draw(
        at: CGPoint(
          x: bounds.width - size.width - 10, y: y + (surface.rowHeight - size.height) / 2),
        withAttributes: attributes)
    }
  }
}
