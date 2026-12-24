import Foundation
import RycoDesign
import SwiftUI

/// A table with every cell laid out.
///
/// `@unchecked Sendable`: never changed after it is made; its text blocks are only drawn on the
/// main thread.
final class TableBlock: @unchecked Sendable {
  struct Row {
    let source: [[Run]]
    let cells: [TextBlock]
    let height: CGFloat
  }

  let rows: [Row]
  let columnWidth: CGFloat
  let columnCount: Int
  let size: CGSize
  /// Where each row starts, and the end of the last.
  let offsets: [CGFloat]

  static let padding = CGSize(width: 10, height: 8)
  static let line: CGFloat = 1

  /// - Parameter previous: rows that did not change are taken from it.
  init(_ table: Table, _ sheet: StyleSheet, previous: TableBlock? = nil) {
    let columnWidth = (160 * max(1, sheet.scale)).rounded()
    self.columnWidth = columnWidth
    columnCount = table.rows.map(\.count).max() ?? 0
    rows = table.rows.enumerated().map { index, source in
      if let previous, index < previous.rows.count, previous.rows[index].source == source,
        previous.columnWidth == columnWidth
      {
        return previous.rows[index]
      }
      let cells = source.map { runs in
        TextBlock(
          TextBuilder.cell(runs, isHeader: index == 0, sheet),
          width: columnWidth - 2 * Self.padding.width - Self.line)
      }
      let empty = sheet.lineHeight(.body)
      let height = cells.map(\.size.height).max() ?? empty
      return Row(
        source: source, cells: cells, height: max(height, empty) + 2 * Self.padding.height)
    }
    // Each row but the first has a line above it; the border goes around everything.
    var offsets = [Self.line]
    for row in rows { offsets.append(offsets.last! + row.height + Self.line) }
    self.offsets = offsets
    size = CGSize(
      width: CGFloat(columnCount) * columnWidth + 2 * Self.line, height: offsets.last!)
  }

  func cellOrigin(row: Int, column: Int) -> CGPoint {
    CGPoint(
      x: CGFloat(column) * columnWidth + 2 * Self.line + Self.padding.width,
      y: offsets[row] + Self.padding.height)
  }

  func cell(at point: CGPoint) -> (row: Int, column: Int)? {
    let column = Int(((point.x - Self.line) / columnWidth).rounded(.down))
    guard let row = rows.indices.last(where: { offsets[$0] <= point.y }), column >= 0,
      column < rows[row].cells.count, point.y < size.height
    else { return nil }
    return (row, column)
  }

  func link(at point: CGPoint) -> MarkdownLink? {
    guard let cell = cell(at: point) else { return nil }
    let origin = cellOrigin(row: cell.row, column: cell.column)
    return rows[cell.row].cells[cell.column].link(
      at: CGPoint(x: point.x - origin.x, y: point.y - origin.y))
  }

  func text(row: Int, column: Int) -> String {
    rows[row].cells[column].storage.plainText
  }

  /// The table as tab-separated lines, which spreadsheets and notes paste as a table.
  var plainText: String {
    rows.indices.map { row in
      rows[row].cells.indices.map {
        text(row: row, column: $0).replacing("\n", with: " ")
      }.joined(separator: "\t")
    }.joined(separator: "\n")
  }

  func firstLink(row: Int, column: Int) -> MarkdownLink? {
    let text = rows[row].cells[column].storage
    var link: MarkdownLink?
    text.enumerateAttribute(.markdownLink, in: NSRange(location: 0, length: text.length)) {
      value, _, stop in
      link = (value as? Box<MarkdownLink>)?.value
      if link != nil { stop.pointee = true }
    }
    return link
  }

  /// Draws the rows inside `rect`; the view draws the border.
  func draw(in rect: CGRect, except hidden: (row: Int, column: Int)? = nil) {
    let line = RycoColorToken.mdHr.sharedColor
    for (index, row) in rows.enumerated() {
      let top = offsets[index]
      guard top <= rect.maxY, top + row.height >= rect.minY else { continue }
      if index == 0 {
        RycoColorToken.mdCodeBg.sharedColor.setFill()
        CGRect(x: 0, y: 0, width: size.width, height: top + row.height).blend()
      } else {
        line.setFill()
        CGRect(x: 0, y: top - Self.line, width: size.width, height: Self.line).blend()
      }
      for (column, cell) in row.cells.enumerated() {
        if column > 0 {
          line.setFill()
          CGRect(
            x: Self.line + CGFloat(column) * columnWidth, y: top, width: Self.line,
            height: row.height
          ).blend()
        }
        if let hidden, hidden == (index, column) { continue }
        cell.draw(at: cellOrigin(row: index, column: column))
      }
    }
  }
}
