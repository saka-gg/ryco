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
    /// What each cell shows, and how wide that is, for the next version of a growing table.
    let texts: [NSAttributedString]
    let needs: [TableColumns.Need]
    let cells: [TextBlock]
    let height: CGFloat
  }

  let rows: [Row]
  /// Where each column starts, with its line, and the end of the last.
  let columns: [CGFloat]
  let size: CGSize
  /// Where each row starts, and the end of the last.
  let offsets: [CGFloat]

  static let padding = CGSize(width: 10, height: 8)
  static let line: CGFloat = 1

  /// - Parameters:
  ///   - available: the width the table fills when its text fits in it.
  ///   - previous: what did not change is taken from it.
  init(
    _ table: Table, _ sheet: StyleSheet, available: CGFloat, previous: TableBlock? = nil
  ) {
    typealias Need = TableColumns.Need
    let measured: [(source: [[Run]], texts: [NSAttributedString], needs: [Need])] =
      table.rows.enumerated().map { index, source in
        if let previous, index < previous.rows.count, previous.rows[index].source == source {
          let row = previous.rows[index]
          return (source, row.texts, row.needs)
        }
        let texts = source.map { TextBuilder.cell($0, isHeader: index == 0, sheet) }
        return (
          source, texts,
          texts.map {
            let widths = LineBreaks.widths(of: $0)
            return Need(line: widths.line, piece: widths.piece)
          }
        )
      }
    let count = table.rows.map(\.count).max() ?? 0
    var needs = [Need](repeating: Need(), count: count)
    for row in measured {
      for (column, need) in row.needs.enumerated() {
        needs[column].line = max(needs[column].line, need.line)
        needs[column].piece = max(needs[column].piece, need.piece)
      }
    }
    let frame = 2 * Self.padding.width + Self.line
    let widths = TableColumns.widths(
      needs, available: available - CGFloat(count) * frame - Self.line, scale: sheet.scale)
    columns = widths.reduce(into: [0]) { $0.append($0.last! + $1 + frame) }

    let empty = sheet.lineHeight(.body)
    rows = measured.enumerated().map { index, row in
      let old = previous.flatMap { index < $0.rows.count ? $0.rows[index] : nil }
      let isSame = old?.source == row.source
      let cells = row.texts.enumerated().map { column, text in
        // Text on one line is laid out no wider than itself: it stays when only the column grows.
        let width = min(widths[column], row.needs[column].line + 1)
        if isSame, let cell = old?.cells[column], cell.container.size.width == width { return cell }
        return TextBlock(text, width: width)
      }
      let height = cells.map(\.size.height).max() ?? empty
      return Row(
        source: row.source, texts: row.texts, needs: row.needs, cells: cells,
        height: max(height, empty) + 2 * Self.padding.height)
    }
    // Each row but the first has a line above it; the border goes around everything.
    var offsets = [Self.line]
    for row in rows { offsets.append(offsets.last! + row.height + Self.line) }
    self.offsets = offsets
    // A table that fits is as wide as the text around it, whatever rounding left over.
    let width = columns.last! + Self.line
    size = CGSize(
      width: width <= available ? max(width, available) : width, height: offsets.last!)
  }

  func cellOrigin(row: Int, column: Int) -> CGPoint {
    CGPoint(
      x: columns[column] + Self.line + Self.padding.width, y: offsets[row] + Self.padding.height)
  }

  func cell(at point: CGPoint) -> (row: Int, column: Int)? {
    guard let row = rows.indices.last(where: { offsets[$0] <= point.y }), point.y < size.height,
      let column = rows[row].cells.indices.last(where: { columns[$0] <= point.x }),
      point.x < columns[column + 1]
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
            x: columns[column], y: top, width: Self.line,
            height: row.height
          ).blend()
        }
        if let hidden, hidden == (index, column) { continue }
        cell.draw(at: cellOrigin(row: index, column: column))
      }
    }
  }
}
