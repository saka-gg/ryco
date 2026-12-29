import Foundation
import RycoDesign
import SwiftUI

/// A text with its finished layout, ready for a text view to adopt.
///
/// `@unchecked Sendable`: TextKit may be used on any thread, one at a time. The worker that builds
/// a block hands it over to the main thread and never touches it again.
final class TextBlock: @unchecked Sendable {
  let storage: NSTextStorage
  let layoutManager = MarkdownLayoutManager()
  let container: FixedTextContainer
  private(set) var size: CGSize = .zero

  /// - Parameter width: nil lays out every line at its full length.
  init(_ text: NSAttributedString, width: CGFloat?) {
    storage = NSTextStorage(attributedString: text)
    container = FixedTextContainer(width: width ?? 1_000_000)
    layoutManager.usesFontLeading = false
    layoutManager.addTextContainer(container)
    storage.addLayoutManager(layoutManager)
    layOut()
  }

  /// Only the lines that change, and those they push down, are laid out again.
  func apply(_ edit: TextEdit) {
    let length = edit.length ?? storage.length - edit.location
    let range = NSRange(location: edit.location, length: length)
    if length == edit.text.length, length > 0,
      (storage.string as NSString).substring(with: range) == edit.text.string
    {
      // Only the looks are new. Replacing the text would lose a selection in it.
      storage.beginEditing()
      edit.text.enumerateAttributes(in: NSRange(location: 0, length: length)) { looks, part, _ in
        storage.setAttributes(
          looks, range: NSRange(location: edit.location + part.location, length: part.length))
      }
      storage.endEditing()
    } else {
      storage.replaceCharacters(in: range, with: edit.text)
    }
    layOut()
  }

  private func layOut() {
    layoutManager.ensureLayout(for: container)
    let used = layoutManager.usedRect(for: container)
    size = CGSize(width: used.maxX.rounded(.up), height: used.maxY.rounded(.up))
  }

  /// Draws the text at `origin` of the current, flipped context.
  func draw(at origin: CGPoint) {
    let glyphs = layoutManager.glyphRange(for: container)
    layoutManager.drawBackground(forGlyphRange: glyphs, at: origin)
    layoutManager.drawGlyphs(forGlyphRange: glyphs, at: origin)
  }

  func link(at point: CGPoint) -> MarkdownLink? {
    guard storage.length > 0 else { return nil }
    let glyph = layoutManager.glyphIndex(for: point, in: container)
    let bounds = layoutManager.boundingRect(
      forGlyphRange: NSRange(location: glyph, length: 1), in: container)
    guard bounds.insetBy(dx: -4, dy: -4).contains(point) else { return nil }
    return storage.markdownLink(at: layoutManager.characterIndexForGlyph(at: glyph))
  }
}

/// A change to a text, nearly always to its end.
///
/// `@unchecked Sendable`: the text is not changed after it is made.
struct TextEdit: @unchecked Sendable {
  let location: Int
  /// How much is replaced; nil is everything to the end.
  let length: Int?
  let text: NSAttributedString

  /// The smallest edit that turns `old` into `new`; nil when they are the same.
  init?(from old: NSAttributedString, to new: NSAttributedString) {
    let common = old.commonPrefix(with: new)
    if common == old.length, common == new.length { return nil }
    location = common
    length = nil
    text = new.attributedSubstring(
      from: NSRange(location: common, length: new.length - common))
  }

  init(location: Int, length: Int?, text: NSAttributedString) {
    self.location = location
    self.length = length
    self.text = text
  }
}

extension NSAttributedString {
  func commonPrefix(with other: NSAttributedString) -> Int {
    let shared = min(length, other.length)
    var limit = 0
    // The characters first, as they are cheap to compare.
    let mine = string as NSString
    let theirs = other.string as NSString
    let step = 256
    var left = [unichar](repeating: 0, count: step)
    var right = left
    characters: while limit < shared {
      let range = NSRange(location: limit, length: min(step, shared - limit))
      mine.getCharacters(&left, range: range)
      theirs.getCharacters(&right, range: range)
      for index in 0..<range.length where left[index] != right[index] {
        limit += index
        break characters
      }
      limit += range.length
    }
    // Never between the halves of a surrogate pair.
    if limit > 0, limit < length, UTF16.isLeadSurrogate(mine.character(at: limit - 1)) {
      limit -= 1
    }
    var offset = 0
    while offset < limit {
      var a = NSRange()
      var b = NSRange()
      var first = attributes(at: offset, effectiveRange: &a)
      var second = other.attributes(at: offset, effectiveRange: &b)
      // Every text has attachments of its own; `.icon` says whether they show the same.
      first[.attachment] = nil
      second[.attachment] = nil
      guard (first as NSDictionary).isEqual(to: second) else { return offset }
      offset = min(limit, a.upperBound, b.upperBound)
    }
    return limit
  }

  func markdownLink(at index: Int) -> MarkdownLink? {
    guard index < length else { return nil }
    return (attribute(.markdownLink, at: index, effectiveRange: nil) as? Box<MarkdownLink>)?.value
  }

  /// The text to copy: icons and places to wrap are left out and line breaks inside a paragraph are ordinary ones.
  var plainText: String {
    string.replacing("\u{fffc}\u{00a0}", with: "").replacing("\u{fffc}", with: "")
      .replacing("◉\u{00a0}", with: "").replacing("\u{2028}", with: "\n")
      .replacing("\t", with: " ").replacing(String(LineBreaks.mark), with: "")
  }
}

/// A container whose width was decided before a view shows it. A text view sets its container's
/// size several times while it is made, and each time would lay the whole text out again.
final class FixedTextContainer: NSTextContainer {
  private let width: CGFloat

  init(width: CGFloat) {
    self.width = width
    super.init(size: CGSize(width: width, height: .greatestFiniteMagnitude))
    lineFragmentPadding = 0
  }

  required init(coder: NSCoder) { fatalError("not used") }

  override var size: CGSize {
    get { super.size }
    set {}
  }
}

/// Gives every line its exact height and draws the bars beside quoted paragraphs.
///
/// A paragraph style alone leaves a line with a character from another font, such as an emoji or
/// a checkbox, a fraction taller, and not always by the same fraction after an edit.
final class MarkdownLayoutManager: NSLayoutManager, NSLayoutManagerDelegate {
  static let barWidth: CGFloat = 2

  /// What is marked behind the text. Looked for as the text is drawn, so it needs no layout and
  /// follows a text that grows.
  var highlight: NSRegularExpression?
  /// The one of those the reader is at, which stands out from the others.
  var currentMatch: NSRange?

  override init() {
    super.init()
    delegate = self
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  /// A text view turns this on and off while it is made, and each change would lay the whole text
  /// out again on the main thread.
  override var allowsNonContiguousLayout: Bool {
    get { false }
    set {}
  }

  /// The space above the line that starts with `character`.
  private func spacing(above character: Int, _ storage: NSTextStorage) -> CGFloat {
    guard character > 0,
      (storage.string as NSString).character(at: character - 1) == unichar(UInt8.newline)
    else { return 0 }
    let style = storage.attribute(.paragraphStyle, at: character, effectiveRange: nil)
    return (style as? NSParagraphStyle)?.paragraphSpacingBefore ?? 0
  }

  func layoutManager(
    _ layoutManager: NSLayoutManager, shouldBreakLineByWordBeforeCharacterAt index: Int
  ) -> Bool {
    guard let storage = textStorage, index < storage.length else { return true }
    return LineBreaks.allowsLine(at: index, in: storage.string as NSString)
  }

  func layoutManager(
    _ layoutManager: NSLayoutManager,
    shouldSetLineFragmentRect line: UnsafeMutablePointer<CGRect>,
    lineFragmentUsedRect used: UnsafeMutablePointer<CGRect>,
    baselineOffset: UnsafeMutablePointer<CGFloat>, in container: NSTextContainer,
    forGlyphRange glyphs: NSRange
  ) -> Bool {
    let character = characterIndexForGlyph(at: glyphs.location)
    guard let storage = textStorage, character < storage.length,
      let baseline = storage.attribute(.lineBaseline, at: character, effectiveRange: nil)
        as? CGFloat,
      let style = storage.attribute(.paragraphStyle, at: character, effectiveRange: nil)
        as? NSParagraphStyle
    else { return false }
    let spacing = spacing(above: character, storage)
    line.pointee.size.height = spacing + style.minimumLineHeight
    used.pointee.origin.y = line.pointee.minY + spacing
    used.pointee.size.height = style.minimumLineHeight
    baselineOffset.pointee = spacing + baseline
    return true
  }

  override func drawBackground(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
    super.drawBackground(forGlyphRange: glyphs, at: origin)
    guard let storage = textStorage else { return }
    let characters = characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
    drawHighlight(in: characters, of: storage, at: origin)
    storage.enumerateAttribute(.quoteBars, in: characters) { value, range, _ in
      guard let bars = (value as? Box<[QuoteBar]>)?.value else { return }
      RycoColorToken.mdBlockquoteBorder.sharedColor.setFill()
      let glyphs = glyphRange(forCharacterRange: range, actualCharacterRange: nil)
      enumerateLineFragments(forGlyphRange: glyphs) { line, _, _, lineGlyphs, _ in
        let spacing = self.spacing(
          above: self.characterIndexForGlyph(at: lineGlyphs.location), storage)
        for bar in bars {
          let top = line.minY + (bar.continues ? 0 : spacing)
          CGRect(x: bar.x, y: top, width: Self.barWidth, height: line.maxY - top)
            .offsetBy(dx: origin.x, dy: origin.y).blend()
        }
      }
    }
  }
}

extension MarkdownLayoutManager {
  fileprivate func drawHighlight(
    in characters: NSRange, of storage: NSTextStorage, at origin: CGPoint
  ) {
    guard let highlight, let container = textContainers.first else { return }
    // The whole text: a match may start above what is drawn now.
    highlight.enumerateMatches(
      in: storage.string, range: NSRange(location: 0, length: storage.length)
    ) { match, _, stop in
      guard let match, match.range.length > 0 else { return }
      if match.range.location >= characters.upperBound { stop.pointee = true }
      guard NSIntersectionRange(match.range, characters).length > 0 else { return }
      enumerateEnclosingRects(
        forGlyphRange: glyphRange(forCharacterRange: match.range, actualCharacterRange: nil),
        withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: container
      ) { rect, _ in
        MatchLook.draw(
          rect.offsetBy(dx: origin.x, dy: origin.y), isCurrent: match.range == self.currentMatch)
      }
    }
  }

  /// Where the first line of a range is.
  func firstRect(of characters: NSRange) -> CGRect {
    guard let container = textContainers.first else { return .zero }
    var first: CGRect?
    enumerateEnclosingRects(
      forGlyphRange: glyphRange(forCharacterRange: characters, actualCharacterRange: nil),
      withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: container
    ) { rect, stop in
      first = rect
      stop.pointee = true
    }
    return first ?? .zero
  }
}

extension CGRect {
  /// Fills this rectangle of the current context over what is there; the theme's lines are
  /// translucent.
  func blend() {
    #if canImport(UIKit)
      UIRectFillUsingBlendMode(self, .normal)
    #else
      fill(using: .sourceOver)
    #endif
  }
}
