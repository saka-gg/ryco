import Foundation
import RycoDesign
import SwiftUI

extension NSAttributedString.Key {
  /// `[QuoteBar]` on every character of a quoted paragraph.
  static let quoteBars = NSAttributedString.Key("RycoQuoteBars")
  /// How far below its top a line has its baseline, on every character.
  static let lineBaseline = NSAttributedString.Key("RycoLineBaseline")
  /// The `Run.Icon` an attachment shows.
  static let icon = NSAttributedString.Key("RycoIcon")
  /// The `MarkdownLink` behind a link's text.
  static let markdownLink = NSAttributedString.Key("RycoMarkdownLink")
}

/// `NSAttributedString` compares attributes as objects, so Swift values travel in a box.
final class Box<Value: Hashable & Sendable>: NSObject, Sendable {
  let value: Value
  init(_ value: Value) { self.value = value }
  override func isEqual(_ object: Any?) -> Bool { (object as? Box)?.value == value }
  override var hash: Int { value.hashValue }
}

/// Turns paragraphs into the attributed string a text view shows.
struct TextBuilder {
  let sheet: StyleSheet
  private let result = NSMutableAttributedString()
  /// A web address gets its mark the first time a text links to it.
  private var markedAddresses: Set<URL> = []

  /// Table cells are narrow, so paths in them get places to wrap even when they are not code.
  private let isCell: Bool

  init(_ sheet: StyleSheet, isCell: Bool = false) {
    self.sheet = sheet
    self.isCell = isCell
  }

  static func text(_ elements: some Sequence<Element>, _ sheet: StyleSheet) -> NSAttributedString {
    var builder = TextBuilder(sheet)
    for element in elements {
      if case .paragraph(let paragraph) = element.content {
        builder.append(paragraph, element.placement)
      }
    }
    return builder.result
  }

  static func cell(_ runs: [Run], isHeader: Bool, _ sheet: StyleSheet) -> NSAttributedString {
    var builder = TextBuilder(sheet, isCell: true)
    let bold = runs.map { run in
      var run = run
      if isHeader { run.traits.insert(.bold) }
      return run
    }
    builder.append(
      Paragraph(kind: .body, runs: bold, marker: nil, length: 0), Placement())
    return builder.result
  }

  private mutating func append(_ paragraph: Paragraph, _ placement: Placement) {
    let kind = paragraph.kind
    let isFirst = result.length == 0
    var first = placement.leading
    var head = first
    if let marker = paragraph.marker {
      head += marker.column
      if marker.alignsRight {
        first = max(first, head - 6 * sheet.scale - sheet.markerWidth(marker.text))
      }
    }
    var base: StyleSheet.Attributes = [
      .paragraphStyle: sheet.paragraphStyle(
        kind, spacing: isFirst ? 0 : placement.spacing, first: first, head: head),
      .lineBaseline: sheet.baseline(kind),
    ]
    if !placement.bars.isEmpty {
      // The view that holds this text draws the bars in the space above it.
      let bars = placement.bars.map {
        QuoteBar(x: $0.x, continues: $0.continues && !isFirst)
      }
      base[.quoteBars] = Box(bars)
    }
    if !isFirst {
      // The line break belongs to the paragraph it ends.
      let last = result.attributes(at: result.length - 1, effectiveRange: nil)
      result.append(NSAttributedString(string: "\n", attributes: last.filter {
        $0.key == .paragraphStyle || $0.key == .quoteBars || $0.key == .lineBaseline
          || $0.key == .font
      }))
    }
    if let marker = paragraph.marker {
      base[.font] = sheet.font(.body)
      base[.foregroundColor] = RycoColorToken.foregroundMuted.sharedColor
      result.append(NSAttributedString(string: marker.text + "\t", attributes: base))
    } else if paragraph.runs.isEmpty {
      return
    }
    for run in paragraph.runs { append(run, kind, base) }
  }

  private mutating func append(
    _ run: Run, _ kind: Paragraph.Kind, _ base: StyleSheet.Attributes
  ) {
    var attributes = base
    attributes[.font] = sheet.font(kind, run.traits)
    attributes[.foregroundColor] = color(run, kind).sharedColor
    if run.traits.contains(.strikethrough) {
      attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
    }
    var text = run.text
    var isCode = run.traits.contains(.code)
    if case .file = run.icon { isCode = true }
    if isCode || isCell { text = LineBreaks.marking(text, isCode: isCode) }
    if let link = run.link {
      attributes[.markdownLink] = Box(link)
      attributes[.link] = Self.address(link)
      if case .url(let url) = link, url.scheme?.hasPrefix("http") == true {
        attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
        if markedAddresses.insert(url).inserted { text = "◉\u{00a0}" + text }
      }
    }
    if let icon = run.icon, let image = sheet.image(icon) {
      let attachment = NSTextAttachment()
      attachment.image = image
      let font = sheet.font(kind)
      let height = (font.pointSize * 1.0).rounded()
      let width = image.size.height > 0 ? height * image.size.width / image.size.height : height
      attachment.bounds = CGRect(
        x: 0, y: (font.capHeight - height) / 2, width: width, height: height)
      let string = NSMutableAttributedString(attachment: attachment)
      let range = NSRange(location: 0, length: string.length)
      string.addAttributes(attributes, range: range)
      string.addAttribute(.icon, value: Box(icon), range: range)
      result.append(string)
      text = "\u{00a0}" + text
    }
    result.append(NSAttributedString(string: text, attributes: attributes))
  }

  private func color(_ run: Run, _ kind: Paragraph.Kind) -> RycoColorToken {
    if run.icon == .skill { return .inlineSkillForeground }
    if run.link != nil { return .mdLink }
    switch kind {
    case .heading: return .mdStrong
    case .caption: return .foregroundMuted
    case .body:
      if run.traits.contains(.code) { return .mdCodeText }
      return run.traits.contains(.bold) ? .mdStrong : .mdBody
    }
  }

  /// What makes the text view treat the text as a link. The app gets the `MarkdownLink` instead.
  private static func address(_ link: MarkdownLink) -> URL {
    if case .url(let url) = link { return url }
    var components = URLComponents()
    components.scheme = "ryco-file"
    components.path = link.text
    return components.url ?? URL(string: "ryco-file:")!
  }
}
