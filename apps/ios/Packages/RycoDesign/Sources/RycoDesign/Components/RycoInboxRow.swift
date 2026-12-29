import SwiftUI

/// The color of a word or a mark in a ``RycoInboxRow``.
public enum RycoInboxTone: Sendable, CaseIterable {
  case plain
  case accent
  case warning
  case danger
  case open
  case merged

  var color: Color {
    switch self {
    case .plain: .ryco.foregroundSecondary
    case .accent: .ryco.accentStrong
    case .warning: .ryco.warning
    case .danger: .ryco.dangerForeground
    case .open: .ryco.success
    case .merged: .ryco.merged
    }
  }
}

/// One line of an inbox on two lines of text. The first has the title and, at its end, what
/// happens now. The second is one sentence of parts, the most important first, because it is cut
/// at its end. In the accessibility sizes the state goes under the title and lines wrap.
///
///     Button(action: open) { RycoInboxRow("Fix login", parts: [.init("storefront")]) }
///       .buttonStyle(.rycoInboxRow(.regular))
public struct RycoInboxRow: View {
  /// The end of the first line.
  public struct Now: Equatable, Sendable {
    public var label: String
    public var tone: RycoInboxTone
    public var glyph: RycoLineGlyph?
    /// How long it has waited, in a quiet color.
    public var waited: String?
    /// Since when it runs; the time follows the label.
    public var startedAt: Date?

    public init(
      _ label: String = "", tone: RycoInboxTone, glyph: RycoLineGlyph? = nil,
      waited: String? = nil, startedAt: Date? = nil
    ) {
      self.label = label
      self.tone = tone
      self.glyph = glyph
      self.waited = waited
      self.startedAt = startedAt
    }
  }

  /// A piece of the second line.
  public struct Part: Equatable, Sendable {
    public var text: String
    public var tone: RycoInboxTone
    public var glyph: RycoLineGlyph?
    public var glyphTone: RycoInboxTone
    /// It belongs to the part before it: a space stands between them, not a dot.
    public var isJoined: Bool
    /// A running time follows the text.
    public var startedAt: Date?
    /// The text is on its way: a bar keeps its place.
    public var isLoading: Bool
    /// The words of the text a search found.
    public var hit: String?

    public init(
      _ text: String, tone: RycoInboxTone = .plain, glyph: RycoLineGlyph? = nil,
      glyphTone: RycoInboxTone = .plain, isJoined: Bool = false, startedAt: Date? = nil,
      isLoading: Bool = false, hit: String? = nil
    ) {
      self.text = text
      self.tone = tone
      self.glyph = glyph
      self.glyphTone = glyphTone
      self.isJoined = isJoined
      self.startedAt = startedAt
      self.isLoading = isLoading
      self.hit = hit
    }
  }

  @Environment(\.rycoTypography) private var typography
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private let title: String
  private let titleHit: String?
  private let isProminent: Bool
  private let now: Now?
  private let parts: [Part]

  /// - Parameters:
  ///   - titleHit: the words of the title a search found.
  ///   - isProminent: a heavier title, for the rows that ask for something.
  public init(
    _ title: String, titleHit: String? = nil, isProminent: Bool = false, now: Now? = nil,
    parts: [Part]
  ) {
    self.title = title
    self.titleHit = titleHit
    self.isProminent = isProminent
    self.now = now
    self.parts = parts
  }

  private var scale: CGFloat { typography.dynamicTypeSize.rycoScale }
  private var isLarge: Bool { typography.dynamicTypeSize.isAccessibilitySize }

  public var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      if isLarge {
        VStack(alignment: .leading, spacing: .ryco.x1) {
          titleText.lineLimit(3).fixedSize(horizontal: false, vertical: true)
          if let now { state(now) }
        }
      } else {
        HStack(spacing: .ryco.x2_5) {
          titleText.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
          if let now { state(now).fixedSize() }
        }
      }
      if isLarge {
        secondLine.lineLimit(3).fixedSize(horizontal: false, vertical: true)
      } else {
        // An icon in a text makes its line taller. An empty one keeps the height and the baseline.
        Text(verbatim: " ")
          .rycoFont(size: 12, lineHeight: 16)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityHidden(true)
          .overlay(alignment: .leadingFirstTextBaseline) { secondLine.lineLimit(1) }
      }
    }
    .multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var titleText: some View {
    marked(title, hit: titleHit, size: 15)
      .foregroundStyle(.ryco.foreground)
      .rycoFont(size: 15, lineHeight: 20, isProminent ? .medium : .regular)
  }

  @ViewBuilder private func state(_ now: Now) -> some View {
    if let start = now.startedAt {
      RycoRunningTimeView(start: start) { time in
        state(now, label: [now.label, time].filter { !$0.isEmpty }.joined(separator: " "))
      }
    } else {
      state(now, label: now.label)
    }
  }

  private func state(_ now: Now, label: String) -> some View {
    Group {
      if isLarge {
        // The time goes below the word where both do not fit; neither is ever cut in the middle.
        ViewThatFits(in: .horizontal) {
          HStack(spacing: .ryco.x2_5) { stateParts(now, label: label) }
          VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: .ryco.x2_5) { stateParts(now, label: label, showsWait: false) }
            if let waited = now.waited { wait(waited) }
          }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
      } else {
        HStack(spacing: 5) { stateParts(now, label: label) }
      }
    }
    .monospacedDigit()
    .foregroundStyle(now.tone.color)
    .rycoFont(size: 12, lineHeight: 16, .medium)
  }

  @ViewBuilder private func stateParts(
    _ now: Now, label: String, showsWait: Bool = true
  ) -> some View {
    if let glyph = now.glyph {
      RycoLineIcon(glyph, size: isLarge ? min(15 * scale, 36) : 15 * scale)
    }
    Text(label)
    if showsWait, let waited = now.waited { wait(waited) }
  }

  private func wait(_ waited: String) -> some View {
    Text(waited).foregroundStyle(.ryco.foregroundSecondary)
  }

  // MARK: The second line

  private var secondLine: some View {
    details
      .foregroundStyle(.ryco.foregroundSecondary)
      .rycoFont(size: 12, lineHeight: 16)
      // A request that arrives takes the place its bar kept.
      .contentTransition(.opacity)
      .animation(reduceMotion ? nil : .ryco(.fade), value: parts.contains { $0.isLoading })
  }

  @ViewBuilder private var details: some View {
    if let start = parts.lazy.compactMap(\.startedAt).first {
      RycoRunningTimeView(start: start) { sentence(time: $0) }
    } else {
      sentence(time: nil)
    }
  }

  /// One text, so that it is cut and wrapped as a sentence is.
  private func sentence(time: String?) -> Text {
    var sentence = Text(verbatim: "")
    for (index, part) in parts.enumerated() {
      if index > 0 { sentence = sentence + Text(verbatim: part.isJoined ? " " : " · ") }
      if let glyph = part.glyph {
        sentence =
          sentence
          + glyph.text(size: min(13 * scale, 30), trailing: 3, color: part.glyphTone.color)
      }
      if part.isLoading {
        let bar = CGSize(width: 210, height: min(8 * scale, 24))
        sentence =
          sentence
          + Text(InlineImages.shared.bar(bar)).foregroundStyle(Color.ryco.foreground)
      }
      var words = marked(part.text, hit: part.hit, size: 12)
      if part.startedAt != nil, let time { words = words + Text(verbatim: " \(time)") }
      if part.tone != .plain {
        words = words.font(font(.medium, size: 12)).foregroundStyle(part.tone.color)
      }
      sentence = sentence + words
    }
    return sentence
  }

  private func marked(_ text: String, hit: String?, size: CGFloat) -> Text {
    guard let hit, let range = text.range(of: hit) else { return Text(verbatim: text) }
    return Text(verbatim: String(text[..<range.lowerBound]))
      + Text(verbatim: String(text[range])).font(font(.bold, size: size))
      .foregroundStyle(Color.ryco.accentStrong)
      + Text(verbatim: String(text[range.upperBound...]))
  }

  private func font(_ weight: RycoFontWeight, size: CGFloat) -> Font {
    .dmSans(weight, size: size * scale)
  }
}

/// The surface of a ``RycoInboxRow``: its margins, its pressed color and the line above it.
public struct RycoInboxRowStyle: ButtonStyle {
  /// How much room a row has.
  public enum Kind: Sendable, CaseIterable {
    /// A row of the card at the top: 56 pt.
    case card
    /// 50 pt.
    case compact
    /// 52 pt.
    case regular

    var minHeight: CGFloat {
      switch self {
      case .card: 56
      case .compact: 50
      case .regular: 52
      }
    }

    var inset: CGFloat { self == .card ? .ryco.x3 : .ryco.x5 }

    /// Above and below the text.
    var padding: (top: CGFloat, bottom: CGFloat) {
      switch self {
      case .card: (9, 10)
      case .compact: (6, 7)
      case .regular: (7, 8)
      }
    }
  }

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let kind: Kind
  private let indent: CGFloat
  private let hasLine: Bool
  private let onPress: () -> Void

  public init(
    _ kind: Kind, indent: CGFloat = 0, hasLine: Bool = false, onPress: @escaping () -> Void = {}
  ) {
    self.kind = kind
    self.indent = indent
    self.hasLine = hasLine
    self.onPress = onPress
  }

  public func makeBody(configuration: Configuration) -> some View {
    let isLarge = dynamicTypeSize.isAccessibilitySize
    configuration.label
      .padding(.top, isLarge ? 14 : kind.padding.top)
      .padding(.bottom, isLarge ? 18 : kind.padding.bottom)
      .padding(.leading, kind.inset + indent)
      .padding(.trailing, kind.inset)
      .frame(maxWidth: .infinity, minHeight: kind.minHeight, alignment: .topLeading)
      .background(
        configuration.isPressed
          ? RycoInboxColor.pressed : kind == .card ? .ryco.card : .ryco.screen
      )
      .overlay(alignment: .top) {
        if hasLine { RycoInboxLine().padding(.leading, kind.inset + indent) }
      }
      .contentShape(.rect)
      .onChange(of: configuration.isPressed) { _, isPressed in if isPressed { onPress() } }
  }
}

extension ButtonStyle where Self == RycoInboxRowStyle {
  public static func rycoInboxRow(
    _ kind: RycoInboxRowStyle.Kind, indent: CGFloat = 0, hasLine: Bool = false,
    onPress: @escaping () -> Void = {}
  ) -> RycoInboxRowStyle {
    RycoInboxRowStyle(kind, indent: indent, hasLine: hasLine, onPress: onPress)
  }
}

enum RycoInboxColor {
  /// A row under a finger. It stands out from the screen and from the card.
  static let pressed = Color(light: "#e9e9ee", dark: "#1f1f1f")
}

struct RycoInboxLine: View {
  var body: some View { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }
}

extension View {
  /// The row's part of the card at the top of an inbox: the card's rows are the list's own, so
  /// that they load one by one, and each brings its piece of the card.
  public func rycoInboxCard(isFirst: Bool, isLast: Bool) -> some View {
    let radius = RycoRadius.card.rawValue
    return clipShape(
      UnevenRoundedRectangle(
        topLeadingRadius: isFirst ? radius : 0, bottomLeadingRadius: isLast ? radius : 0,
        bottomTrailingRadius: isLast ? radius : 0, topTrailingRadius: isFirst ? radius : 0,
        style: .circular)
    )
    .padding(.horizontal, .ryco.x2)
  }
}
