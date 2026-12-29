import Foundation
import RycoMarkdown
import RycoRuntime

/// A diff as the rows of a list. Built on a worker: a large one has thousands.
struct DiffRows: Sendable {
  enum Kind: Character, Sendable {
    case context = " "
    case added = "+"
    case deleted = "-"
    case separator = "@"
    case remark = "!"
  }

  struct Row: Sendable {
    let kind: Kind
    /// What is drawn: spaces for tabs, and the start of a line too long to read.
    let text: String
    /// The line itself, where it is not what is drawn.
    let whole: String?
    /// How many monospaced columns `text` takes; nil when it has to be measured.
    let columns: Int?
    let number: Int?
    let section: ReviewSection?
  }

  /// A longer line is minified code or data.
  private static let longestLine = 1000
  /// Beyond it colors would arrive long after the reader has moved on.
  private static let mostColoredLines = 12_000

  /// Another one for another reading.
  let id = UUID()
  let rows: [Row]
  /// Of the widest row.
  let columns: Int
  /// Digits of the highest line number.
  let digits: Int

  @concurrent static func read(_ diff: ReviewDiff) async -> DiffRows {
    var sections = diff.sections[...]
    var (old, new) = (0, 0)
    var widest = 0
    // By bytes: with Windows line ends, "\r\n" is one character that is not "\n".
    let lines = diff.text.utf8.split(separator: UInt8(ascii: "\n"), omittingEmptySubsequences: false)
      .map { Substring($0) }
    let rows = zip(diff.kinds, lines).enumerated().map { index, line in
      let kind = Kind(rawValue: line.0) ?? .remark
      var section: ReviewSection?
      while let next = sections.first, next.line <= index {
        (old, new) = (next.oldLine, next.newLine)
        section = next
        sections.removeFirst()
      }
      let number: Int?
      switch kind {
      case .context:
        number = new
        old += 1
        new += 1
      case .added:
        number = new
        new += 1
      case .deleted:
        number = old
        old += 1
      case .separator, .remark: number = nil
      }
      let shown = shown(line.1)
      let isPlain = shown.text.utf8.allSatisfy { $0 < 0x80 }
      let length = isPlain ? shown.text.utf8.count : shown.text.count
      // Wide letters take up to two columns.
      widest = max(widest, isPlain ? length : length * 2)
      return Row(
        kind: kind, text: shown.text, whole: shown.isWhole ? nil : String(line.1),
        columns: isPlain ? length : nil, number: number,
        section: kind == .separator ? section : nil)
    }
    return DiffRows(rows: rows, columns: widest, digits: String(max(old, new)).count)
  }

  private static func shown(_ line: Substring) -> (text: String, isWhole: Bool) {
    if line.utf8.last == UInt8(ascii: "\r") {
      return (shown(Substring(line.unicodeScalars.dropLast())).text, false)
    }
    let hasTabs = line.utf8.contains(UInt8(ascii: "\t"))
    let isLong = line.utf8.count > longestLine
    guard hasTabs || isLong else { return (String(line), true) }
    var text = isLong ? String(line.prefix(longestLine)) : String(line)
    if hasTabs { text = text.replacing("\t", with: "    ") }
    if isLong { text += "…" }
    return (text, false)
  }

  /// The lines around `index` that changed or stand together: what is between two separators.
  func block(around index: Int) -> String {
    let start = rows[..<index].lastIndex { $0.kind == .separator }.map { $0 + 1 } ?? 0
    let end = rows[index...].firstIndex { $0.kind == .separator } ?? rows.endIndex
    return rows[start..<end].filter { $0.kind != .remark }.map { $0.whole ?? $0.text }
      .joined(separator: "\n")
  }

  /// The colors of each row's text. Each side is code of its own, so the lines are read twice: a
  /// deleted quote must not turn everything after it into a string.
  @concurrent func colors(in language: String) async -> [[RycoCodeRun]]? {
    guard rows.count <= Self.mostColoredLines else { return nil }
    var colors = [[RycoCodeRun]](repeating: [], count: rows.count)
    for (side, other) in [(Kind.added, Kind.deleted), (.deleted, .added)] {
      // Without a deleted line the new side has colored everything.
      if side == .deleted, !rows.contains(where: { $0.kind == .deleted }) { break }
      let indices = rows.indices.filter {
        rows[$0].kind != other && rows[$0].kind != .remark
      }
      // A separator is an empty line, so the numbers match.
      let lines = indices.map { rows[$0].kind == .separator ? "" : rows[$0].text }
      guard let runs = await RycoCodeColors.runs(of: lines, language: language) else { return nil }
      for (index, run) in zip(indices, runs) where side == .added || rows[index].kind == .deleted {
        colors[index] = run
      }
    }
    return colors
  }
}
