/// Where a growing markdown text's finished blocks end.
///
/// CommonMark parses blocks in order: once a blank line is followed by a line that starts a new
/// top-level block, nothing appended later changes how the text before that line parses. So the
/// text splits there into a finished part, parsed once, and a tail, parsed for every update.
///
/// The boundary is conservative. It is the start of a complete line, outside any fenced code
/// block and not after a line that may open an HTML block (some of those run across blank lines),
/// that follows either a block nothing can continue (an ATX heading, a fence opened in column 0)
/// or a blank line, when it begins in column 0 and does not continue an open list. A link
/// reference definition applies to the whole text, so anything outside a code block that may be
/// one disables the split.
struct StablePrefix {
  /// Everything before this offset is finished.
  private(set) var end = 0
  private(set) var mayHoldDefinition = false

  private enum Previous { case blank, closed, other }

  /// Moves `end` as far as `text` allows. `text` must begin with the text of the last call, since
  /// scanning resumes where that left off.
  mutating func advance(in text: some RandomAccessCollection<UInt8>) {
    if mayHoldDefinition { return }
    let text = text.dropFirst(0)
    func at(_ offset: Int) -> UInt8 { text[text.index(text.startIndex, offsetBy: offset)] }
    let count = text.count
    var fence: (marker: UInt8, length: Int, isTopLevel: Bool)?
    var previous = Previous.closed
    // How far lines are indented that belong to the open list's last item. A list continues
    // across blank lines.
    var listIndent: Int?
    // Set by a line that ends the list unless it continues a paragraph in it.
    var mayListHaveEnded = false
    // Off once it is unclear what later lines belong to, as after an HTML block, which may run to
    // the end of the text.
    var isJudging = true
    var start = end

    while start < count {
      var stop = start
      while stop < count, at(stop) != .newline { stop += 1 }
      // The last line may still grow, so it cannot be judged yet.
      let isComplete = stop < count
      let line = Line(start: start, end: stop > start && at(stop - 1) == 13 ? stop - 1 : stop)
      defer { start = stop + 1 }

      if let open = fence {
        if let run = line.fence(at), run.marker == open.marker, run.length >= open.length,
          line.isBlank(from: run.end, at)
        {
          previous = open.isTopLevel ? .closed : .other
          fence = nil
        } else {
          previous = .other
        }
        continue
      }
      if line.mayHoldDefinition(at) {
        // What was found finished before stays correct only without the definition.
        mayHoldDefinition = true
        end = 0
        return
      }
      let isBlank = line.isBlank(from: line.start, at)
      if let listIndent, !isBlank, line.indent(at) >= listIndent {
        // Whatever this opens, a fence included, ends with the item, if there still is one.
        if mayListHaveEnded, line.fence(at) != nil || line.mayOpenHTML(at) { isJudging = false }
        previous = .other
        continue
      }
      let first = line.start < line.end ? at(line.start) : nil
      let item = line.listItem(at)
      if isJudging, isComplete {
        let isInColumnZero = first != nil && first != .space && first != .tab
        if previous == .closed
          || (previous == .blank && isInColumnZero && !(listIndent != nil && item != nil))
        {
          end = line.start
          listIndent = nil
        }
      }
      if line.mayOpenHTML(at) || line.isIndentedWithTab(at) { isJudging = false }
      if let item {
        // An empty item may end at the next line, and only a list that starts with 1 may follow a
        // paragraph directly.
        let mayFollowText = previous == .other && (listIndent == nil || mayListHaveEnded)
        if item.isEmpty || (mayFollowText && !item.mayFollowText) {
          isJudging = false
        }
        listIndent = item.indent
        mayListHaveEnded = false
        previous = .other
      } else if let run = line.fence(at), run.opens {
        listIndent = nil
        fence = (run.marker, run.length, first == run.marker)
        previous = .other
      } else if isBlank {
        previous = .blank
      } else if line.isHeading(at) {
        previous = .closed
        listIndent = nil
      } else {
        previous = .other
        mayListHaveEnded = true
      }
    }
  }

  private struct Line {
    let start: Int
    let end: Int

    typealias Text = (Int) -> UInt8

    /// The first offset after at most three spaces.
    private func indented(_ at: Text) -> Int {
      var offset = start
      while offset < end, offset - start < 3, at(offset) == .space { offset += 1 }
      return offset
    }

    func isBlank(from offset: Int, _ at: Text) -> Bool {
      (offset..<max(offset, end)).allSatisfy { at($0) == .space || at($0) == .tab }
    }

    func fence(_ at: Text) -> (marker: UInt8, length: Int, end: Int, opens: Bool)? {
      let first = indented(at)
      guard first < end, at(first) == UInt8(ascii: "`") || at(first) == UInt8(ascii: "~") else {
        return nil
      }
      let marker = at(first)
      var offset = first
      while offset < end, at(offset) == marker { offset += 1 }
      guard offset - first >= 3 else { return nil }
      // A backtick fence's info string may not contain a backtick; such a line is a paragraph.
      let opens =
        marker != UInt8(ascii: "`")
        || !(offset..<end).contains { at($0) == UInt8(ascii: "`") }
      return (marker, offset - first, offset, opens)
    }

    func indent(_ at: Text) -> Int {
      ((start..<end).first { at($0) != .space } ?? end) - start
    }

    /// How wide a tab is depends on where it stands, which is not worth working out.
    func isIndentedWithTab(_ at: Text) -> Bool {
      (start..<end).first { at($0) != .space }.map { at($0) == .tab } ?? false
    }

    /// A list item that starts on this line, and how far its other lines are indented.
    func listItem(_ at: Text) -> (indent: Int, isEmpty: Bool, mayFollowText: Bool)? {
      if isRule(at) { return nil }
      var offset = indented(at)
      var mayFollowText = true
      guard offset < end else { return nil }
      if [UInt8(ascii: "-"), UInt8(ascii: "+"), UInt8(ascii: "*")].contains(at(offset)) {
        offset += 1
      } else {
        let digits = offset
        while offset < end, (48...57).contains(at(offset)) { offset += 1 }
        guard (1...9).contains(offset - digits), offset < end,
          at(offset) == UInt8(ascii: ".") || at(offset) == UInt8(ascii: ")")
        else { return nil }
        mayFollowText = offset - digits == 1 && at(digits) == UInt8(ascii: "1")
        offset += 1
      }
      guard offset == end || at(offset) == .space || at(offset) == .tab else { return nil }
      let text = (offset..<end).first { at($0) != .space }
      guard let text, at(text) != .tab else { return (offset - start + 1, true, false) }
      // More than four spaces are one space and indented code.
      return (text - start - (text - offset > 4 ? text - offset - 1 : 0), false, mayFollowText)
    }

    /// "* * *" is a line across the page and not a list.
    private func isRule(_ at: Text) -> Bool {
      let marks = (start..<end).lazy.map(at).filter { $0 != .space && $0 != .tab }
      guard let mark = marks.first, mark == UInt8(ascii: "*") || mark == UInt8(ascii: "-") else {
        return false
      }
      return marks.allSatisfy { $0 == mark } && marks.count > 2
    }

    func isHeading(_ at: Text) -> Bool {
      var offset = start
      while offset < end, at(offset) == UInt8(ascii: "#") { offset += 1 }
      guard (1...6).contains(offset - start) else { return false }
      return offset == end || at(offset) == .space || at(offset) == .tab
    }

    func mayOpenHTML(_ at: Text) -> Bool {
      let first = indented(at)
      return first < end && at(first) == UInt8(ascii: "<")
    }

    /// A definition may sit in a quote or a list item and its label may span lines, so any "]:"
    /// counts.
    func mayHoldDefinition(_ at: Text) -> Bool {
      guard end - start > 1 else { return false }
      return (start..<end - 1).contains {
        at($0) == UInt8(ascii: "]") && at($0 + 1) == UInt8(ascii: ":")
      }
    }
  }
}

extension UInt8 {
  static let newline = UInt8(ascii: "\n")
  static let space = UInt8(ascii: " ")
  static let tab = UInt8(ascii: "\t")
}
