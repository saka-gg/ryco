import RycoDesign
import SwiftUI

/// What a search marks in a text.
public struct MarkdownHighlight: Equatable, Sendable {
  /// A regular expression, which ignores case.
  public var pattern: String
  /// Which match the reader is at, counted from the start of the text; nil when it is not in this
  /// text. One beyond the last is the last: the text on screen can have fewer than its source.
  public var current: Int?

  public init(_ pattern: String, current: Int? = nil) {
    self.pattern = pattern
    self.current = current
  }
}

/// Where the match the reader is at is: `rect` in the coordinates of `view`.
public typealias MarkdownMatchAction = @MainActor (_ rect: CGRect, _ view: PlatformView) -> Void

/// How matches look, here and in texts the app draws itself.
public enum MatchLook {
  /// The match the reader is at has a line around it: a stronger color alone is hard to tell apart.
  public static let fill = 0.35
  public static let currentFill = 0.6
  public static let lineWidth: CGFloat = 1.5
  public static let radius: CGFloat = 2

  /// Marks a rectangle of the current context.
  static func draw(_ rect: CGRect, isCurrent: Bool) {
    let color = RycoColorToken.warning.sharedColor
    color.withAlphaComponent(isCurrent ? currentFill : fill).setFill()
    rect.blend()
    guard isCurrent else { return }
    RycoColorToken.foreground.sharedColor.setStroke()
    let line = rect.insetBy(dx: lineWidth / 2, dy: lineWidth / 2)
    #if canImport(UIKit)
      let path = UIBezierPath(roundedRect: line, cornerRadius: radius)
    #else
      let path = NSBezierPath(roundedRect: line, xRadius: radius, yRadius: radius)
    #endif
    path.lineWidth = lineWidth
    path.stroke()
  }
}

/// The match the reader is at, in a document.
struct LocatedMatch {
  let segment: Segment.ID
  let layoutManager: MarkdownLayoutManager
  let range: NSRange
  /// Within what the segment scrolls sideways, or within the segment when it does not.
  let rect: CGRect
  /// Where that starts in the container.
  let origin: CGPoint
}

extension MarkdownDocument {
  /// The `index`th match, or the last when there are fewer.
  func match(_ index: Int, of expression: NSRegularExpression) -> LocatedMatch? {
    var last: LocatedMatch?
    var left = index
    for (position, segment) in segments.enumerated() {
      let start = CGPoint(x: segment.placement.leading, y: offsets[position])
      for text in segment.texts {
        let storage = text.block.storage
        let matches = expression.matches(
          in: storage.string, range: NSRange(location: 0, length: storage.length)
        ).filter { $0.range.length > 0 }
        guard let match = left < matches.count ? matches[left] : matches.last else { continue }
        let manager = text.block.layoutManager
        last = LocatedMatch(
          segment: segment.id, layoutManager: manager, range: match.range,
          rect: manager.firstRect(of: match.range).offsetBy(dx: text.origin.x, dy: text.origin.y),
          origin: CGPoint(x: start.x + text.inset.x, y: start.y + text.inset.y))
        if left < matches.count { return last }
        left -= matches.count
      }
    }
    return last
  }
}

extension Segment {
  struct PlacedText {
    let block: TextBlock
    /// Within what scrolls sideways.
    let origin: CGPoint
    /// Where what scrolls sideways starts in the segment.
    var inset = CGPoint.zero
  }

  /// Its texts in reading order.
  @MainActor var texts: [PlacedText] {
    switch content {
    case .text(let block):
      // Text keeps its own indents, so it starts at the edge.
      return [PlacedText(block: block, origin: CGPoint(x: -placement.leading, y: 0))]
    case .code(let block):
      var y = CodeBlock.padding.height
      return block.parts.map { part in
        defer { y += part.size.height }
        return PlacedText(
          block: part, origin: CGPoint(x: CodeBlock.padding.width, y: y),
          inset: CGPoint(x: 0, y: block.headerHeight + 1))
      }
    case .table(let table):
      return table.rows.enumerated().flatMap { row, content in
        content.cells.enumerated().map { column, cell in
          PlacedText(block: cell, origin: table.cellOrigin(row: row, column: column))
        }
      }
    case .image, .rule: return []
    }
  }
}
