/// A place in the output. Lines count from the first one ever printed, so it stays with its text
/// while old lines leave.
public struct TerminalPosition: Hashable, Comparable, Sendable {
  public var line: Int
  public var column: Int

  public init(line: Int, column: Int) {
    self.line = line
    self.column = column
  }

  public static func < (left: Self, right: Self) -> Bool {
    (left.line, left.column) < (right.line, right.column)
  }
}

extension TerminalEmulator {
  /// Every line there is, by the numbers of `TerminalPosition`.
  public var lineRange: Range<Int> { trimmedCount..<trimmedCount + lineCount }

  /// The word there, or the space between words. A path and an address count as one word.
  public func word(at position: TerminalPosition) -> Range<TerminalPosition>? {
    guard lineRange.contains(position.line) else { return nil }
    let line = line(position.line - trimmedCount)
    let column = min(max(position.column, 0), columns - 1)
    func kind(_ column: Int) -> Int {
      // The second half of a wide character belongs to the first.
      let cell = line.cells[column]
      let text = line.text(at: cell.width == 0 && column > 0 ? column - 1 : column)
      guard let scalar = text.unicodeScalars.first, !scalar.properties.isWhitespace else {
        return 0
      }
      return "\"'`()[]{}<>|,;│".unicodeScalars.contains(scalar) ? 2 : 1
    }
    let wanted = kind(column)
    var start = column
    while start > 0, kind(start - 1) == wanted { start -= 1 }
    var end = column + 1
    while end < columns, kind(end) == wanted { end += 1 }
    return TerminalPosition(line: position.line, column: start)..<TerminalPosition(
      line: position.line, column: end)
  }

  /// The text between two places. Rows a long line was broken into come back as one line.
  public func text(in range: Range<TerminalPosition>) -> String {
    var text = ""
    let first = max(range.lowerBound.line, lineRange.lowerBound)
    let last = min(range.upperBound.line, lineRange.upperBound - 1)
    guard first <= last else { return "" }
    for number in first...last {
      let line = line(number - trimmedCount)
      if number > first, !line.isWrapped { text += "\n" }
      let start = number == range.lowerBound.line ? range.lowerBound.column : 0
      let end = number == range.upperBound.line ? range.upperBound.column : columns
      let continues = number < last && self.line(number + 1 - trimmedCount).isWrapped
      text += line.text(from: start, to: min(end, columns), trimmed: !continues)
    }
    return text
  }

  /// Everything, without the empty rows after the last line.
  public var wholeText: String {
    var end = lineCount
    while end > 0, line(end - 1).trimmedLength == 0 { end -= 1 }
    guard end > 0 else { return "" }
    return text(
      in: TerminalPosition(line: trimmedCount, column: 0)..<TerminalPosition(
        line: trimmedCount + end - 1, column: columns))
  }
}
