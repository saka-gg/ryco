import Foundation

/// A code block's text, cut into parts so that no view gets thousands of lines tall.
@MainActor
final class CodeBlock {
  let id: Int
  private(set) var language: String?
  private(set) var text: String
  private(set) var parts: [TextBlock]
  let sheet: StyleSheet

  nonisolated static let padding = CGSize(width: 14, height: 12)
  static let headerHeight: CGFloat = 42

  nonisolated init(id: Int, code: Code, parts: [TextBlock], sheet: StyleSheet) {
    self.id = id
    language = code.language
    text = code.text
    self.parts = parts
    self.sheet = sheet
  }

  func apply(_ change: CodeChange) {
    language = change.code.language
    text = change.code.text
    for (index, edit) in change.edits { parts[index].apply(edit) }
    parts.removeLast(parts.count - change.keptCount)
    parts += change.added
  }

  /// The size of the text, without the padding around it.
  var textSize: CGSize {
    parts.reduce(into: .zero) { size, part in
      size.width = max(size.width, part.size.width)
      size.height += part.size.height
    }
  }

  var headerHeight: CGFloat { max(Self.headerHeight, sheet.codeLineHeight + 16) }

  /// With the header, its line, and the border.
  var height: CGFloat { headerHeight + 1 + textSize.height + 2 * Self.padding.height + 2 }
}

struct CodeChange: Sendable {
  var code: Code
  var edits: [(part: Int, edit: TextEdit)] = []
  var keptCount = 0
  var added: [TextBlock] = []
}

/// Turns growing code into the smallest changes of a `CodeBlock`. Used by one worker at a time.
final class CodeComposer {
  /// How many lines a part holds.
  private static let partLines = 100

  private var code = Code(language: nil, text: "")
  private var bytes: [UInt8] = []
  /// Where each line starts in `bytes`.
  private var starts: [Int] = []
  /// The lines' lengths on screen, in UTF-16 units with the line break.
  private var lengths: [Int] = []
  private var session: Highlighter.Session?
  /// The lines whose final colors are on screen.
  private var coloredCount = 0
  /// Whether every line has its color.
  private(set) var isColored = false

  /// The width long lines are broken at; nil lets them run on.
  private let wrapWidth: CGFloat?

  init(wrapWidth: CGFloat? = nil) { self.wrapWidth = wrapWidth }

  /// - Parameter deadline: when to stop coloring; nil colors nothing.
  func update(_ code: Code, _ sheet: StyleSheet, until deadline: ContinuousClock.Instant?)
    -> CodeChange?
  {
    let new = Array(code.text.utf8)
    if code.language != self.code.language { reset() }
    let limit = min(new.count, bytes.count)
    let isPrefix = memcmp(new, bytes, limit) == 0
    let shared = isPrefix ? limit : (0..<limit).first { new[$0] != bytes[$0] } ?? limit
    let isSame = !starts.isEmpty && shared == new.count && shared == bytes.count
    if let session, !session.rewind(to: shared) {
      self.session = nil
      coloredCount = 0
    }
    // The first line whose text differs from what is on screen.
    let first = isSame ? starts.count : starts.lastIndex { $0 <= shared } ?? 0
    self.code = code
    bytes = new
    if !isSame {
      isColored = false
      starts.removeSubrange(first...)
      starts.append(first == 0 ? 0 : lineEnd(starts[first - 1]) + 1)
      while case let end = lineEnd(starts.last!), end < bytes.count { starts.append(end + 1) }
    }

    var recolored = 0..<0
    if let language = code.language {
      if let deadline, !isColored {
        let session = session ?? Highlighter.Session(language: language)
        self.session = session
        isColored = session.update(bytes, until: deadline)
        recolored = min(coloredCount, session.lines.count)..<session.lines.count
        coloredCount = session.settledCount
      } else {
        coloredCount = min(coloredCount, first)
      }
    } else {
      isColored = true
    }
    if isSame, recolored.isEmpty { return nil }
    return change(text: first, colors: recolored, sheet)
  }

  private func reset() {
    session = nil
    coloredCount = 0
    isColored = false
    bytes = []
    starts = []
  }

  private func lineEnd(_ start: Int) -> Int {
    bytes[start...].firstIndex(of: .newline) ?? bytes.count
  }

  /// - Parameters:
  ///   - first: the first line whose text is new; so are all lines after it.
  ///   - colors: the lines whose colors are new. Lines after them stay plain, and replacing them
  ///     too would make coloring a long block cost its length again in every turn.
  private func change(text first: Int, colors: Range<Int>, _ sheet: StyleSheet) -> CodeChange {
    let size = Self.partLines
    let oldParts = (lengths.count + size - 1) / size
    let parts = (starts.count + size - 1) / size
    var change = CodeChange(code: code, keptCount: min(oldParts, parts))

    func replace(_ lines: Range<Int>, toEnd: Bool) {
      guard let firstPart = lines.first.map({ $0 / size }) else { return }
      for part in firstPart...(lines.upperBound - 1) / size {
        let start = part * size
        let range = lines.clamped(to: start..<min(start + size, starts.count))
        let text = NSMutableAttributedString()
        var newLengths: [Int] = []
        for line in range {
          let before = text.length
          // Every line carries the break before it, so a line is replaced without its neighbours.
          if line > start {
            text.append(NSAttributedString(string: "\n", attributes: sheet.codeAttributes(nil)))
          }
          appendLine(line, to: text, sheet)
          newLengths.append(text.length - before)
        }
        if part < oldParts {
          let location = lengths[start..<range.lowerBound].reduce(0, +)
          change.edits.append(
            (part, TextEdit(location: location, length: toEnd ? nil : text.length, text: text)))
        } else {
          change.added.append(TextBlock(text, width: wrapWidth))
        }
        lengths.replaceSubrange(
          range.lowerBound..<(toEnd ? lengths.count : range.upperBound), with: newLengths)
      }
    }
    replace(colors.clamped(to: 0..<min(first, starts.count)), toEnd: false)
    replace(min(first, starts.count)..<starts.count, toEnd: true)
    return change
  }

  private func appendLine(_ line: Int, to text: NSMutableAttributedString, _ sheet: StyleSheet) {
    let start = starts[line]
    let end = line + 1 < starts.count ? starts[line + 1] - 1 : bytes.count
    var position = start
    if let session, line < session.lines.count {
      for token in session.lines[line] where start + token.end > position {
        let next = min(start + token.end, end)
        text.append(
          NSAttributedString(
            string: String(decoding: bytes[position..<next], as: UTF8.self),
            attributes: sheet.codeAttributes(token.style)))
        position = next
      }
    }
    if position < end {
      text.append(
        NSAttributedString(
          string: String(decoding: bytes[position..<end], as: UTF8.self),
          attributes: sheet.codeAttributes(nil)))
    }
  }
}
