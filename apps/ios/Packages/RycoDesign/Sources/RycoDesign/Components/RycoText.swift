import SwiftUI

/// Ryco's name as a text mark, with the build stage beside it.
public struct RycoWordmark: View {
  private let stage: String?
  private let isCompact: Bool

  /// - Parameter stage: "Dev", "Preview" or "Alpha"; nil shows no stage.
  public init(stage: String? = "Alpha") {
    self.stage = stage
    isCompact = false
  }

  private init(isCompact: Bool) {
    stage = nil
    self.isCompact = isCompact
  }

  /// Only the "R", in a 44 pt square.
  public static var compact: RycoWordmark { RycoWordmark(isCompact: true) }

  public var body: some View {
    if isCompact {
      Text("R")
        .kerning(-0.8)
        .rycoFont(.title, .bold)
        .foregroundStyle(.ryco.foreground)
        .frame(width: 44, height: 44)
        .accessibilityLabel("Ryco")
    } else {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        HStack(spacing: .ryco.x2) {
          Text("Ryco")
            .kerning(-0.4)
            .rycoFont(.headline, .bold)
            .foregroundStyle(.ryco.foreground)
          if let stage {
            Text(stage.uppercased())
              .kerning(1.1)
              .rycoFont(.micro, .bold)
              .foregroundStyle(.ryco.foregroundMuted)
              .padding(.horizontal, .ryco.x2)
              .padding(.vertical, .ryco.x1)
              .background(.ryco.subtle, in: .capsule)
          }
        }
        Text("Mobile control surface for your live coding environments")
          .rycoFont(.label, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      .accessibilityElement(children: .combine)
    }
  }
}

/// Ryco's letter mark, in the foreground color.
public struct RycoLogo: View {
  private let size: CGFloat

  public init(size: CGFloat) { self.size = size }

  public var body: some View {
    Image("Brand/letter", bundle: .module)
      .resizable()
      .scaledToFit()
      .foregroundStyle(.ryco.foreground)
      .frame(width: size, height: size)
      .accessibilityLabel("Ryco")
  }
}

/// Text with every word of a search query emphasized, for search results and message matches.
public struct RycoHighlightedText: View {
  @Environment(\.rycoTypography) private var typography
  private let text: String
  private let query: String
  private let style: RycoTextStyle
  private let weight: RycoFontWeight
  private let color: Color
  private let highlightColor: Color

  public init(
    _ text: String, query: String, style: RycoTextStyle = .label,
    weight: RycoFontWeight = .regular, color: Color = .ryco.foregroundMuted, highlightColor: Color = .ryco.foreground
  ) {
    self.text = text
    self.query = query
    self.style = style
    self.weight = weight
    self.color = color
    self.highlightColor = highlightColor
  }

  public var body: some View {
    Text(attributedText).rycoFont(style, weight)
  }

  private var attributedText: AttributedString {
    var result = AttributedString(text)
    result.foregroundColor = color
    for range in RycoHighlight.ranges(of: query, in: text) {
      guard let range = Range(range, in: result) else { continue }
      result[range].foregroundColor = highlightColor
      result[range].font = typography.font(style, .bold)
    }
    return result
  }
}

/// Finds the words of a search query in a text.
public enum RycoHighlight {
  /// Every case-insensitive occurrence of each word of the query, in order, overlaps merged.
  public static func ranges(of query: String, in text: String) -> [Range<String.Index>] {
    var found: [Range<String.Index>] = []
    for word in Set(query.lowercased().split(whereSeparator: \.isWhitespace)) {
      var start = text.startIndex
      while start < text.endIndex,
        let match = text.range(of: word, options: .caseInsensitive, range: start..<text.endIndex)
      {
        found.append(match)
        start = match.upperBound
      }
    }
    found.sort { $0.lowerBound < $1.lowerBound }
    return found.reduce(into: []) { merged, range in
      if let last = merged.last, range.lowerBound <= last.upperBound {
        merged[merged.count - 1] = last.lowerBound..<max(last.upperBound, range.upperBound)
      } else {
        merged.append(range)
      }
    }
  }
}

/// A text field in Ryco's input surface.
public struct RycoTextField: View {
  private let prompt: String
  private let axis: Axis
  private let isCode: Bool
  @Binding private var text: String

  /// `isCode` sets names, paths and commands in the type of code.
  public init(
    _ prompt: String, text: Binding<String>, axis: Axis = .horizontal, isCode: Bool = false
  ) {
    self.prompt = prompt
    self.isCode = isCode
    self.axis = axis
    _text = text
  }

  public var body: some View {
    TextField(
      prompt, text: $text, prompt: Text(prompt).foregroundStyle(.ryco.placeholder), axis: axis
    )
    .textFieldStyle(.plain)
    .tint(.ryco.primary)
    .rycoInputSurface(isCode: isCode)
  }
}

extension View {
  /// The input surface, for a `SecureField` or an editor that ``RycoTextField`` does not cover.
  public func rycoInputSurface(isCode: Bool = false) -> some View {
    modifier(RycoInputFont(isCode: isCode))
      .foregroundStyle(.ryco.foreground)
      .padding(.horizontal, .ryco.x3_5)
      .padding(.vertical, .ryco.x3)
      .frame(minHeight: 52)
      .rycoSurface(.ryco.input, border: .ryco.inputBorder)
  }
}

private struct RycoInputFont: ViewModifier {
  let isCode: Bool

  func body(content: Content) -> some View {
    if isCode { content.rycoMono(.footnote) } else { content.rycoFont(.body) }
  }
}
