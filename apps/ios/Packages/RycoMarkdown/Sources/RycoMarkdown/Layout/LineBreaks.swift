import CoreText
import SwiftUI

/// Where long names may wrap.
///
/// The text system knows no place to break in `apps/ios/App_Thread.swift` but after a slash, and in
/// a Windows path only between the drive and the rest. Left alone it cuts such names at any
/// letter. A zero-width space after each separator gives it better places; `plainText` leaves them
/// out again, so nothing that is copied has them.
enum LineBreaks {
  static let mark: Character = "\u{200b}"
  private static let markUnit: unichar = 0x200b

  /// A shorter word moves to the next line whole.
  static let shortestSplit = 12

  /// `text` with a place to break after each separator inside its long words.
  /// - Parameter isCode: false splits only words that look like a path or an identifier, so a
  ///   long word with a hyphen or a period stays as it was written.
  static func marking(_ text: String, isCode: Bool) -> String {
    guard text.utf8.contains(where: isSeparator) else { return text }
    let units = Array(text.utf16)
    var result: [unichar] = []
    result.reserveCapacity(units.count + 16)
    var start = 0
    while start < units.count {
      var end = start
      while end < units.count, !isSpace(units[end]) { end += 1 }
      if end - start >= shortestSplit, isCode || units[start..<end].contains(where: isPathLike) {
        mark(units[start..<end], into: &result)
      } else {
        result += units[start..<end]
      }
      while end < units.count, isSpace(units[end]) {
        result.append(units[end])
        end += 1
      }
      start = end
    }
    return String(decoding: result, as: UTF16.self)
  }

  private static func mark(_ word: ArraySlice<unichar>, into result: inout [unichar]) {
    /// The first of the separators just before this character.
    var separators: Int?
    for index in word.indices {
      let unit = word[index]
      if isSeparator(unit) {
        separators = separators ?? index
      } else if let first = separators {
        separators = nil
        // Not after what a name starts with, as in "/usr", "--force", "D:\" and "https://", nor
        // inside a version.
        let isStart = first == word.startIndex || word[first - 1] == colon
        let isNumber = word[index - 1] == period && isDigit(unit) && !isStart
          && isDigit(word[first - 1])
        if !isStart, !isNumber { result.append(markUnit) }
      }
      result.append(unit)
    }
  }

  /// Whether a line may start at `index`, where the text system would start one. It would also
  /// split what a name starts with, such as "D:" from "\Code", and "--" from "force".
  static func allowsLine(at index: Int, in text: NSString) -> Bool {
    guard index > 0, index < text.length else { return true }
    let next = text.character(at: index)
    var first = index - 1
    if isSlash(next) { return isSpace(text.character(at: first)) }
    guard isSeparator(text.character(at: first)) else { return true }
    while first > 0, isSeparator(text.character(at: first - 1)) { first -= 1 }
    guard first > 0 else { return false }
    let before = text.character(at: first - 1)
    return !isSpace(before) && before != colon
  }

  /// How wide `text` is on one line, and how wide its widest piece that cannot wrap is.
  static func widths(of text: NSAttributedString) -> (line: CGFloat, piece: CGFloat) {
    guard text.length > 0 else { return (0, 0) }
    let string = text.string as NSString
    // Where each character starts. Asking for one at a time walks the line anew every time.
    var edges = [CGFloat?](repeating: nil, count: string.length + 1)
    let line = CTLineCreateWithAttributedString(text)
    edges[string.length] = CTLineGetTypographicBounds(line, nil, nil, nil)
    CTLineEnumerateCaretOffsets(line) { offset, index, isLeading, _ in
      if isLeading, index < string.length { edges[index] = offset }
    }
    // Core Text measures a stand-in for an icon, so this is what the icon takes beyond that.
    var icons: [Int: CGFloat] = [:]
    text.enumerateAttribute(.attachment, in: NSRange(location: 0, length: text.length)) {
      value, range, _ in
      if let icon = value as? NSTextAttachment { icons[range.location] = icon.bounds.width }
    }
    /// Up to each character, with the icons before it.
    var widths = [CGFloat](repeating: 0, count: string.length + 1)
    for index in 0..<string.length {
      let start = edges[index] ?? edges[..<index].last.flatMap { $0 } ?? 0
      edges[index] = start
      // A character of several units, such as an emoji, has its width at the first.
      let next = edges[index + 1] ?? start
      widths[index + 1] = widths[index] + (icons[index] ?? abs(next - start))
    }

    var widest: (line: CGFloat, piece: CGFloat) = (0, 0)
    var lineStart = 0
    var pieceStart = 0
    for index in 0...string.length {
      let unit = index < string.length ? string.character(at: index) : lineSeparator
      if isIdeograph(unit) {
        // A line may end before and after nearly every one.
        widest.piece = max(
          widest.piece, widths[index] - widths[pieceStart], widths[index + 1] - widths[index])
        pieceStart = index + 1
        continue
      }
      guard isSpace(unit) || unit == markUnit else { continue }
      widest.piece = max(widest.piece, widths[index] - widths[pieceStart])
      pieceStart = min(index + 1, string.length)
      if unit == lineSeparator || unit == newline {
        widest.line = max(widest.line, widths[index] - widths[lineStart])
        lineStart = min(index + 1, string.length)
      }
    }
    return (widest.line.rounded(.up), widest.piece.rounded(.up))
  }

  // MARK: Characters

  private static let colon = unichar(UInt8(ascii: ":"))
  private static let period = unichar(UInt8(ascii: "."))
  private static let newline = unichar(UInt8(ascii: "\n"))
  private static let lineSeparator: unichar = 0x2028

  private static func isSeparator(_ unit: UInt8) -> Bool { isSeparator(unichar(unit)) }

  private static func isSeparator(_ unit: unichar) -> Bool {
    switch unit {
    case 0x5c, 0x2f, 0x2d, 0x5f, 0x2e: true  // \ / - _ .
    default: false
    }
  }

  private static func isSlash(_ unit: unichar) -> Bool { unit == 0x5c || unit == 0x2f }

  private static func isPathLike(_ unit: unichar) -> Bool { isSlash(unit) || unit == 0x5f }

  private static func isDigit(_ unit: unichar) -> Bool { unit >= 0x30 && unit <= 0x39 }

  /// Chinese, Japanese and Korean, which wrap without spaces.
  private static func isIdeograph(_ unit: unichar) -> Bool {
    (0x2e80...0x9fff).contains(unit) || (0xac00...0xd7a3).contains(unit)
      || (0xf900...0xfaff).contains(unit) || (0xff00...0xffee).contains(unit)
  }

  /// White space a line may end at; not a no-break space.
  private static func isSpace(_ unit: unichar) -> Bool {
    unit == 0x20 || unit == 0x09 || unit == newline || unit == lineSeparator
  }
}

/// How a table shares the width there is among its columns.
enum TableColumns {
  /// What one column's text needs.
  struct Need: Equatable {
    /// All of it on one line.
    var line: CGFloat = 0
    /// Its widest piece that cannot wrap.
    var piece: CGFloat = 0
  }

  /// The least room for text that wraps, so a column does not become a tower of single words.
  static let readable: CGFloat = 88
  /// A wide table's columns wrap their text here.
  static let comfortable: CGFloat = 160

  /// The width of each column's text. The columns fill `available`, unless what they need at
  /// least is wider: then the table is as wide as it needs to be, and scrolls.
  static func widths(_ needs: [Need], available: CGFloat, scale: CGFloat) -> [CGFloat] {
    guard !needs.isEmpty else { return [] }
    let scale = max(1, scale)
    // Part of the next column stays in sight, so it is clear that there is more.
    let widest = max(readable, min(comfortable * scale, available * 0.8))
    let least = needs.map { need in
      min(need.line, max(min(need.piece, widest), min(readable * scale, widest)))
    }
    let floor = least.reduce(0, +)
    let lines = needs.map(\.line).reduce(0, +)
    let widths: [CGFloat]
    if floor > available {
      widths = zip(needs, least).map { min($0.line, max($1, widest)) }
    } else if lines > available {
      let share = (available - floor) / (lines - floor)
      widths = zip(needs, least).map { $1 + ($0.line - $1) * share }
    } else {
      // Room to spare goes where the text is.
      let share = lines > 0 ? available / lines : 0
      let even = available / CGFloat(needs.count)
      widths = needs.map { lines > 0 ? $0.line * share : even }
    }
    return widths.map { $0.rounded(.down) }
  }
}
