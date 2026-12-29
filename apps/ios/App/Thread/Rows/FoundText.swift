import RycoDesign
import RycoMarkdown
import SwiftUI

/// The reader's own text, with what a search found in it marked as in a reply.
struct FoundText: View {
  let text: String
  let pattern: String?
  /// Which match the reader is at, if it is in this text.
  let current: Int?
  let onShow: MarkdownMatchAction

  var body: some View {
    if let pattern,
      let expression = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive)
    {
      marked(expression)
        .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
          GeometryReader { proxy in
            if current != nil, let layout = layouts.first {
              CurrentMatch(
                rects: rects(in: layout.layout, at: proxy[layout.origin]), onShow: onShow)
            }
          }
          .allowsHitTesting(false)
          .accessibilityHidden(true)
        }
    } else {
      Text(text)
    }
  }

  private func marked(_ expression: NSRegularExpression) -> Text {
    let marked = NSMutableAttributedString(string: text)
    let whole = NSRange(location: 0, length: marked.length)
    let color = UIColor(Color.ryco.warning.opacity(MatchLook.fill))
    let matches = expression.matches(in: text, range: whole).map(\.range)
    for match in matches { marked.addAttribute(.backgroundColor, value: color, range: match) }
    func part(_ start: Int, _ end: Int) -> Text {
      let part = marked.attributedSubstring(from: NSRange(location: start, length: end - start))
      return Text(
        (try? AttributedString(part, including: \.uiKit)) ?? AttributedString(part.string))
    }
    guard let current, !matches.isEmpty else { return part(0, whole.length) }
    let match = matches[min(current, matches.count - 1)]
    let (before, after) = (part(0, match.lowerBound), part(match.upperBound, whole.length))
    let found = part(match.lowerBound, match.upperBound).customAttribute(CurrentMark())
    return Text("\(before)\(found)\(after)")
  }

  /// One rectangle a line.
  private func rects(in layout: Text.Layout, at origin: CGPoint) -> [CGRect] {
    layout.compactMap { line in
      line.filter { $0[CurrentMark.self] != nil }.map(\.typographicBounds.rect)
        .reduce(nil) { $0?.union($1) ?? $1 }?
        .offsetBy(dx: origin.x, dy: origin.y)
    }
  }
}

private struct CurrentMark: TextAttribute {}
