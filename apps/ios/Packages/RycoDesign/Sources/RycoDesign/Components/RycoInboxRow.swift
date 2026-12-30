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

  /// What waits behind the row, in place of ``Now``: a button of its own, which
  /// ``SwiftUICore/View/rycoInboxCapsule(_:)`` puts over the row.
  public struct Capsule: Equatable, Sendable {
    public var label: String
    public var glyph: RycoLineGlyph

    public init(_ label: String, glyph: RycoLineGlyph) {
      self.label = label
      self.glyph = glyph
    }
  }

  @Environment(\.rycoTypography) private var typography
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private let title: String
  private let titleHit: String?
  private let isProminent: Bool
  private let now: Now?
  private let capsule: Capsule?
  private let isExpanded: Bool?
  private let parts: [Part]

  /// - Parameters:
  ///   - titleHit: the words of the title a search found.
  ///   - isProminent: a heavier title, for the rows that ask for something.
  ///   - capsule: stands where `now` would.
  ///   - isExpanded: for a row that folds the ones below it, an arrow at the end of its first line.
  ///   - parts: without any, the row is its first line only.
  public init(
    _ title: String, titleHit: String? = nil, isProminent: Bool = false, now: Now? = nil,
    capsule: Capsule? = nil, isExpanded: Bool? = nil, parts: [Part]
  ) {
    self.title = title
    self.titleHit = titleHit
    self.isProminent = isProminent
    self.now = now
    self.capsule = capsule
    self.isExpanded = isExpanded
    self.parts = parts
  }

  private var scale: CGFloat { typography.dynamicTypeSize.rycoScale }
  private var isLarge: Bool { typography.dynamicTypeSize.isAccessibilitySize }

  public var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      if isLarge {
        VStack(alignment: .leading, spacing: .ryco.x1) {
          titleText.lineLimit(3).fixedSize(horizontal: false, vertical: true)
          if hasState {
            HStack(spacing: .ryco.x2_5) {
              state
              if let isExpanded {
                Spacer(minLength: 0)
                arrow(isExpanded, size: 30)
              }
            }
          }
        }
      } else {
        HStack(spacing: .ryco.x2_5) {
          titleText.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
          if hasState {
            HStack(spacing: 5) {
              state
              if let isExpanded { arrow(isExpanded, size: 16) }
            }
            .fixedSize()
          }
        }
      }
      if parts.isEmpty {
        EmptyView()
      } else if isLarge {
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

  private var hasState: Bool { capsule != nil || now != nil || isExpanded != nil }

  @ViewBuilder private var state: some View {
    if let capsule {
      // It keeps the place. The button that is seen and touched lies over the whole row.
      RycoInboxCapsule(capsule)
        .hidden()
        .anchorPreference(key: CapsulePlace.self, value: .bounds) {
          CapsulePlace(capsule: capsule, bounds: $0)
        }
        // The line keeps its height.
        .padding(.vertical, isLarge ? .ryco.x1 : -3)
    } else if let now {
      state(now)
    }
  }

  private func arrow(_ isExpanded: Bool, size: CGFloat) -> some View {
    RycoLineIcon(.chevronDown, size: size)
      .foregroundStyle(.ryco.foregroundSecondary)
      .rotationEffect(.degrees(isExpanded ? 0 : -90))
      // Its own turn, whatever moves the rows below.
      .animation(
        reduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.22), value: isExpanded)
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

/// What waits behind a row: 26 pt high, in the color of what asks for something.
struct RycoInboxCapsule: View {
  /// `warning` on its own faint fill is too light to read on white.
  private static let text = Color(light: "#7d5506", dark: "#c99a3a")

  @Environment(\.rycoTypography) private var typography
  private let capsule: RycoInboxRow.Capsule
  private let isPressed: Bool

  init(_ capsule: RycoInboxRow.Capsule, isPressed: Bool = false) {
    self.capsule = capsule
    self.isPressed = isPressed
  }

  var body: some View {
    let size = typography.dynamicTypeSize
    let isLarge = size.isAccessibilitySize
    HStack(spacing: isLarge ? .ryco.x2 : .ryco.x1) {
      RycoLineIcon(capsule.glyph, size: isLarge ? min(15 * size.rycoScale, 36) : 15 * size.rycoScale)
      Text(capsule.label)
        .rycoFont(size: 12, lineHeight: 16, .medium)
        .lineLimit(1)
        .minimumScaleFactor(isLarge ? 0.6 : 1)
    }
    .foregroundStyle(Self.text)
    .padding(.leading, isLarge ? .ryco.x3 : 7)
    .padding(.trailing, isLarge ? 18 : 9)
    .padding(.vertical, isLarge ? .ryco.x1 : 0)
    .frame(minHeight: 26)
    .background(.ryco.warning.opacity(isPressed ? 0.28 : 0.15), in: .rect(cornerRadius: 30))
  }
}

/// Where a row keeps the place of its capsule.
private struct CapsulePlace: PreferenceKey {
  let capsule: RycoInboxRow.Capsule
  let bounds: Anchor<CGRect>

  static let defaultValue: CapsulePlace? = nil

  static func reduce(value: inout CapsulePlace?, nextValue: () -> CapsulePlace?) {
    value = value ?? nextValue()
  }
}

private struct CapsuleStyle: ButtonStyle {
  let capsule: RycoInboxRow.Capsule

  func makeBody(configuration: Configuration) -> some View {
    RycoInboxCapsule(capsule, isPressed: configuration.isPressed)
      .contentShape(CapsuleReach())
  }
}

/// 44 pt to a finger, almost all of it below: the row above has its own taps.
private struct CapsuleReach: Shape {
  func path(in rect: CGRect) -> Path {
    let more = max(0, .ryco.touchTarget - rect.height)
    let above = min(3, more)
    return Path(
      CGRect(
        x: rect.minX - 4, y: rect.minY - above, width: rect.width + 8, height: rect.height + more))
  }
}

extension View {
  /// Around the button of a ``RycoInboxRow`` with a ``RycoInboxRow/Capsule``: makes that a button
  /// too. VoiceOver does not stop at it, so the row offers the same as an action.
  ///
  /// - Parameter onHold: what holding the row does, for a finger that rests on the capsule.
  public func rycoInboxCapsule(
    _ action: @escaping () -> Void, onHold: (() -> Void)? = nil
  ) -> some View {
    overlayPreferenceValue(CapsulePlace.self) { place in
      if let place {
        GeometryReader { geometry in
          let bounds = geometry[place.bounds]
          RycoHoldButton(action: action, onHold: onHold) { EmptyView() }
            .buttonStyle(CapsuleStyle(capsule: place.capsule))
            .frame(width: bounds.width, height: bounds.height)
            .offset(x: bounds.minX, y: bounds.minY)
        }
        .accessibilityHidden(true)
      }
    }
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
    /// One line inside an open group: 44 pt. With a second line such a row is ``compact``.
    case member

    var minHeight: CGFloat {
      switch self {
      case .card: 56
      case .compact: 50
      case .regular: 52
      case .member: 44
      }
    }

    var inset: CGFloat { self == .card ? .ryco.x3 : .ryco.x5 }

    /// Above and below the text.
    var padding: (top: CGFloat, bottom: CGFloat) {
      switch self {
      case .card: (9, 10)
      case .compact: (6, 7)
      case .regular: (7, 8)
      case .member: (12, 12)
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
